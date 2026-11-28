import type { Story } from "../lib/stories.js";
import { USER_AGENT } from "../lib/http.js";
import type { ImageCache } from "./cache.js";
import { findFiles, notToShow, safeDecode, type Photo } from "./wikimedia.js";

/**
 * Named things in a story, looked up on Wikidata (free, no key): people, companies, places, venues, products. Names
 * come from every report's headline, including outlets that bar AI use: this is word matching, no model reads them.
 * A name can mean several things ("Cannington" in Perth or Somerset, Honda the carmaker or the town in Colombia); the
 * one whose description and place fit the story is used, and a name nothing fits clearly is left out.
 */

const SPARQL = "https://query.wikidata.org/sparql";
const TIMEOUT_MS = 30_000;
const NAMES_PER_QUERY = 10;
/** Wikidata's query service allows five queries at once from one address. */
const QUERIES_AT_ONCE = 2;
const LONGEST_NAME = 4;
/** Wikidata items with fewer sitelinks (Wikipedia articles in any language) are too obscure to be what a story means. */
const MIN_SITELINKS = 2;

/** What Wikidata says about one item with that name or alias. */
export interface WikidataItem {
  id: string;
  label: string;
  description: string;
  /** Wikipedia articles about it, in all languages: how well known it is. */
  links: number;
  types: string[];
  image?: string;
  logo?: string;
  /** Its Commons category, for photos of it beyond the one Wikidata names. */
  category?: string;
  lat?: number;
  lon?: number;
}

export type EntityKind = "person" | "place" | "thing";

/** A name in the story, matched to the Wikidata item that fits. */
export interface Entity {
  name: string;
  item: WikidataItem;
  kind: EntityKind;
  /** Reports whose headline names it; the written headline counts twice. */
  mentions: number;
}

const HUMAN = "Q5";
const LOGO_MENTIONS = 2;
const POLITICAL_PARTY = "Q7278";
export const isParty = (item: WikidataItem) => item.types.includes(POLITICAL_PARTY) || /\bpolitical (party|alliance)\b/i.test(item.description);
/**
 * Items that are never what a news story names: disambiguation pages, family and given names, asteroids, taxa, lists,
 * fictional characters, languages, peoples, scripts, days and months ("Russian", "Friday", "Bond" the character),
 * and historical countries ("Poland" as the Polish–Lithuanian Commonwealth).
 */
const NOT_A_SUBJECT = new Set([
  "Q4167410", "Q101352", "Q202444", "Q12308941", "Q11879590", "Q3409032", "Q3863", "Q16521", "Q13406463", "Q13442814",
  "Q15632617", "Q95074", "Q4167836", "Q22808320", "Q34770", "Q1288568", "Q33742", "Q41710", "Q2472587", "Q8192",
  "Q47150325", "Q47018901", "Q41825", "Q577", "Q12737077", "Q1445650", "Q1197685", "Q15275719", "Q132241", "Q3186692",
  "Q9174", "Q1189816", "Q3024240",
]);
const FAMILY_NAME = "Q101352";
const BUSINESS = /\b(company|business|brand|retailer|chain|manufacturer|maker|developer|store|corporation|group|conglomerate)\b/i;
/** States, countries, continents: a satellite view says nothing about the story, so they are offered last. */
const BROAD = /^(state|territory|federal territory|country|island country|sovereign state|continent|province|region|terrestrial continent)\b/i;
/** Films, albums, songs, books, series, games, paintings, bands: right only when the story is about one. */
const CREATIVE_WORK = new Set([
  "Q11424", "Q482994", "Q134556", "Q7366", "Q105543609", "Q7725634", "Q571", "Q47461344", "Q5398426", "Q15416", "Q7889",
  "Q3305213", "Q215380", "Q24856", "Q1259759", "Q169930", "Q208569", "Q2188189", "Q21191270", "Q63952888",
]);

/** Words at the start of a clause that are capitalised only for that reason ("Teen charged…"). */
const CLAUSE_START = /(^|[:.?!|—–]\s+|\s[-–]\s|["“‘'(]\s*)$/;
const SMALL = new Set(["of", "the", "de", "van", "von", "da", "del", "bin", "al", "le", "la", "du"]);
/** Capitalised words that never start a name in a headline; titles and roles before a name ("Dr Glenn Taylor"). */
const NOT_NAMES = new Set(
  ("I A An The This That These Those It He She They We You His Her Their Our My Its Why How What Who When Where Which " +
    "Watch Live Breaking Exclusive Opinion Analysis Explainer Update Review Podcast Video Photos " +
    "In On At For After Before With As From By To Of And But Or If Is Are Was Were Will Can Could Should Would May Might " +
    "Not No Yes All Some More Most Over Under Into Amid About Against During Behind " +
    "Mr Mrs Ms Dr Sir Dame Judge Justice President Premier Prime Minister Senator Treasurer Coach Captain Chief King Queen " +
    "Prince Princess Pope Professor Prof General Detective Constable Sergeant Officer Commissioner Mayor Governor Leader " +
    "Opposition Former Ex Star Veteran Boss Accused Alleged").split(" "),
);
/**
 * Royal titles are part of how royals are named ("Princess of Wales", "King Charles"); Wikidata knows these names as
 * aliases of the person ("Catherine, Princess of Wales"), so the title stays on the name.
 */
const ROYAL = new Set(["King", "Queen", "Prince", "Princess", "Duke", "Duchess"]);
const ROYAL_NAME = /^(King|Queen|Prince|Princess|Duke|Duchess) /;
/** "Iranian", "Russian", "Tasmanian", "Japanese": words describing a place or people, not a name in themselves. */
const DEMONYM = /(ian|ean|can|ese|ish|ic)$/;
const DATE = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|yesterday)\b/i;

/** Longer joining words some Title Case styles leave lower case ("Swims Through the Strait with Friends"). */
const MINOR_WORDS = new Set("with from into onto over than that upon about after under near past till until when while what your their this then them they were have been more versus".split(" "));

/**
 * Title Case capitalises every ordinary word: one lower-case word ("adopted") makes it a sentence, however many
 * names it holds ("Bo Derek and John Corbett adopted Gene Hackman's dog").
 */
function isTitleCase(words: string[]): boolean {
  const long = words.slice(1).filter((w) => w.length >= 4 && /^\p{L}/u.test(w));
  return long.length >= 3 && !long.some((w) => /^\p{Ll}/u.test(w) && !MINOR_WORDS.has(w));
}

interface Token {
  word: string;
  at: number;
  /** Written with a possessive ("Sydney's"): the name ends here. */
  possessive: boolean;
}

/** Whole runs of capitalised words ("Castle Towers", "University of Nottingham"), without the title before a name. */
function runsIn(title: string): { words: string[]; opens: boolean }[] {
  const tokens: Token[] = [...title.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’.&-]*/gu)].map((m) => ({
    word: m[0].replace(/['’]s$/u, "").replace(/['’.]$/u, ""),
    at: m.index,
    possessive: /['’]s?$/u.test(m[0]),
  }));
  const runs: { words: string[]; opens: boolean }[] = [];
  let run: Token[] = [];
  const close = () => {
    while (run.length && ((NOT_NAMES.has(run[0]!.word) && !(ROYAL.has(run[0]!.word) && run.length > 1)) || DATE.test(run[0]!.word))) run.shift();
    while (run.length && SMALL.has(run[run.length - 1]!.word)) run.pop();
    if (run.length) runs.push({ words: run.map((t) => t.word), opens: CLAUSE_START.test(title.slice(0, run[0]!.at)) });
    run = [];
  };
  tokens.forEach((t, i) => {
    const prev = tokens[i - 1];
    const joined = prev && title.slice(prev.at + prev.word.length, t.at).replace(/['’]s?/u, "").trim() === "" && !prev.possessive;
    if (!joined) close();
    const capital = /^\p{Lu}/u.test(t.word) || (/^\d/.test(t.word) && run.length > 0);
    if (capital || (SMALL.has(t.word) && run.length > 0)) run.push(t);
    else close();
    if (t.possessive) close();
  });
  close();
  return runs;
}

/**
 * Names in headlines: each run of capitalised words, and its first words ("Castle Towers" from "Castle Towers Shopping
 * Centre"); never its last words alone ("Health" from "SA Health"). A title-case headline's names count only when a
 * sentence-case headline of the same story also capitalises them; a lone word opening a clause only when the story
 * capitalises it elsewhere; and a lone word the story also writes in lower case ("Shopping") is not a name.
 */
export function namesIn(titles: string[]): Map<string, number> {
  const words = titles.map((title) => [...title.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’.&-]*/gu)].map((m) => ({ word: m[0].replace(/['’]s?$/u, ""), at: m.index })));
  const titleCase = words.map((list) => isTitleCase(list.map((t) => t.word)));
  const midSentence = new Set<string>();
  const lower = new Set<string>();
  words.forEach((list, n) => {
    if (titleCase[n]) return;
    for (const t of list) {
      if (/^\p{Ll}/u.test(t.word)) lower.add(t.word);
      else if (/^\p{Lu}/u.test(t.word) && !CLAUSE_START.test(titles[n]!.slice(0, t.at))) midSentence.add(t.word);
    }
  });
  const counts = new Map<string, number>();
  titles.forEach((title, n) => {
    const seen = new Set<string>();
    for (const { words: run, opens } of runsIn(title)) {
      for (let length = Math.min(run.length, LONGEST_NAME); length >= 1; length--) {
        const part = run.slice(0, length);
        if (SMALL.has(part[part.length - 1]!) || /^\d/.test(part[0]!)) continue;
        const name = part.join(" ");
        const w = part[0]!;
        if (length === 1 && (w.length < 3 || (opens && !midSentence.has(w)) || lower.has(w.toLowerCase()) || DEMONYM.test(w))) continue;
        if (titleCase[n] && !part.every((x) => SMALL.has(x) || midSentence.has(x))) continue;
        if (!seen.has(name)) {
          seen.add(name);
          counts.set(name, (counts.get(name) ?? 0) + 1);
        }
      }
    }
  });
  return counts;
}

function sparqlQuery(names: string[]): string {
  const values = names.map((n) => `${JSON.stringify(n)}@en`).join(" ");
  return `SELECT ?name ?item ?label ?desc ?links (GROUP_CONCAT(DISTINCT STRAFTER(STR(?type), "entity/"); separator=" ") AS ?types)
  (SAMPLE(?img) AS ?image) (SAMPLE(?lg) AS ?logo) (SAMPLE(?cat) AS ?category) (SAMPLE(?coord) AS ?where) WHERE {
  VALUES ?name { ${values} }
  { ?item rdfs:label ?name } UNION { ?item skos:altLabel ?name }
  ?item wikibase:sitelinks ?links .
  FILTER(?links >= ${MIN_SITELINKS})
  OPTIONAL { ?item wdt:P31 ?type }
  OPTIONAL { ?item wdt:P18 ?img }
  OPTIONAL { ?item wdt:P154 ?lg }
  OPTIONAL { ?item wdt:P373 ?cat }
  OPTIONAL { ?item wdt:P625 ?coord }
  OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label) = "en") }
  OPTIONAL { ?item schema:description ?desc FILTER(LANG(?desc) = "en") }
} GROUP BY ?name ?item ?label ?desc ?links`;
}

const fileName = (url: string) => safeDecode(url.split("/").pop() ?? "").replace(/_/g, " ");

async function lookupBatch(names: string[]): Promise<Map<string, WikidataItem[]>> {
  const res = await fetch(SPARQL, {
    method: "POST",
    headers: { "user-agent": USER_AGENT, accept: "application/sparql-results+json", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ query: sparqlQuery(names) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Wikidata ${res.status}`);
  const body = (await res.json()) as { results: { bindings: Record<string, { value: string }>[] } };
  const found = new Map<string, WikidataItem[]>(names.map((n) => [n, []]));
  for (const b of body.results.bindings) {
    const v = (k: string) => b[k]?.value;
    const point = v("where")?.match(/Point\(([-\d.]+) ([-\d.]+)\)/);
    found.get(v("name")!)?.push({
      id: v("item")!.split("/").pop()!,
      label: v("label") ?? v("name")!,
      description: v("desc") ?? "",
      links: Number(v("links") ?? 0),
      types: (v("types") ?? "").split(" ").filter(Boolean),
      ...(v("image") ? { image: fileName(v("image")!) } : {}),
      ...(v("logo") ? { logo: fileName(v("logo")!) } : {}),
      ...(v("category") ? { category: v("category") } : {}),
      ...(point ? { lon: Number(point[1]), lat: Number(point[2]) } : {}),
    });
  }
  return found;
}

/** Every Wikidata item named so, cached a week. A failed lookup is not cached; the next edition asks again. */
export async function wikidataItems(names: string[], cache: ImageCache): Promise<Map<string, WikidataItem[]>> {
  const key = (n: string) => `wd2:${n}`;
  const unique = [...new Set(names)];
  const todo = unique.filter((n) => !cache.has(key(n)));
  let next = 0;
  let failed = 0;
  const worker = async () => {
    while (next < todo.length) {
      const batch = todo.slice(next, (next += NAMES_PER_QUERY));
      try {
        for (const [name, items] of await lookupBatch(batch)) cache.set(key(name), items);
      } catch {
        failed += batch.length;
      }
    }
  };
  await Promise.all(Array.from({ length: QUERIES_AT_ONCE }, worker));
  if (failed) console.log(`Wikidata lookup failed for ${failed} of ${todo.length} names; they are tried again next edition.`);
  return new Map(unique.map((n) => [n, cache.get<WikidataItem[]>(key(n)) ?? []]));
}

export function kindOf(item: WikidataItem): EntityKind {
  if (item.types.includes(HUMAN)) return "person";
  return item.lat !== undefined ? "place" : "thing";
}

function storyTitles(story: Story): string[] {
  return [story.writeup?.summary?.headline, ...story.items.map((i) => i.title)].filter((t): t is string => Boolean(t));
}

/** Every name in the story's headlines, with how many reports name it; the written headline counts twice. */
function storyNames(story: Story): Map<string, number> {
  const mentions = namesIn(storyTitles(story));
  if (story.writeup?.summary?.headline) for (const [name, n] of namesIn([story.writeup.summary.headline])) mentions.set(name, (mentions.get(name) ?? 0) + n);
  return mentions;
}

/** Looks up every story's names in a few large requests, so choosing story by story then reads the cache. */
export async function prefetchEntities(stories: Story[], cache: ImageCache): Promise<void> {
  await wikidataItems(stories.flatMap((s) => [...storyNames(s).keys()]), cache);
}

const AUSTRALIAN_SECTIONS = /^(australia|local-|politics|mining|sport)/;
const AUSTRALIAN_WORDS = /\b(Australia|Australian|New South Wales|Victoria|Queensland|Tasmania|Perth|Sydney|Melbourne|Brisbane|Adelaide|Hobart|Darwin|Canberra)\b/;
const inAustralia = (item: WikidataItem) => item.lat !== undefined && item.lon !== undefined && item.lat < -9 && item.lat > -45 && item.lon > 112 && item.lon < 160;
const DESCRIPTION_STOP = new Set(
  "the and of in a an for from with on at by to is its it former based known located founded since born who which that people company city town state country national international american british english australian french german new south north east west central".split(" "),
);
/** What a person's description says they do, matched to the kind of story ("Australian cricketer" in Sport). */
const ROLE_BY_SECTION: [RegExp, RegExp][] = [
  [/^sport$/, /\b(player|footballer|cricketer|athlete|coach|tennis|golfer|swimmer|cyclist|driver|jockey|boxer|sprinter|rugby|basketball|netball|umpire|referee|captain)\b/i],
  [/^(politics|australia|world|local-|new-zealand)/, /\b(politician|minister|premier|senator|president|prime minister|member of|leader|governor|mayor|diplomat|monarch|king|queen)\b/i],
  [/^(mining|tech|gaming|science-tech)$/, /\b(businessman|businesswoman|entrepreneur|executive|chief executive|ceo|founder|investor|billionaire|economist|engineer|scientist)\b/i],
  [/^entertainment$/, /\b(actor|actress|singer|musician|rapper|director|producer|comedian|presenter|host|writer|author|model|dancer|band)\b/i],
];

const stem = (w: string) => w.slice(0, 5);
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Description words the story also uses, beyond the name itself ("suburb of Perth" for Cannington in a Perth story). */
function sharedWords(item: WikidataItem, name: string, storyStems: Set<string>): number {
  const own = new Set(fold(`${name} ${item.label}`).split(/[^\p{L}\p{N}]+/u).map(stem));
  const words = fold(item.description).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4 && !DESCRIPTION_STOP.has(w) && !own.has(stem(w)));
  return new Set(words.filter((w) => storyStems.has(stem(w))).map(stem)).size;
}

/**
 * How well an item fits the story: description words the story uses, Australian places and organisations for an
 * Australian story, and how well known it is. A place far away from an Australian story loses.
 */
function fit(item: WikidataItem, name: string, storyStems: Set<string>, australian: boolean, localChoice: boolean): { score: number; shared: number } {
  const shared = sharedWords(item, name, storyStems);
  let score = 2 * shared + Math.log10(1 + item.links);
  if (australian && AUSTRALIAN_WORDS.test(item.description)) score += 2;
  // Cannington in Perth over Cannington in Somerset; but China is not penalised for being abroad.
  if (australian && localChoice && item.lat !== undefined) score += inAustralia(item) ? 2 : -2;
  return { score, shared };
}

/** The fitting item must beat the next one by this much; otherwise the name is ambiguous here and left out. */
const CLEAR_LEAD = 0.75;
/** And score at least this: a single obscure match with nothing in the story pointing to it is left out. */
const MIN_FIT = 1.5;
/** A one-word name matched only by an alias ("Council" for the EU Council) needs to be this well known, or fit. */
const FAMOUS = 50;
/** A person nothing in the story describes is used only when this well known and the only person of that name. */
const FAMOUS_PERSON = 20;

/** Whether this item can be what the story means by the name. */
function eligible(item: WikidataItem, name: string, shared: number, section: string, humans: number, storyStems: Set<string>): boolean {
  if (item.types.some((t) => NOT_A_SUBJECT.has(t))) return false;
  // Generic ideas have lower-case labels on Wikidata ("initial public offering"); named things are capitalised.
  if (/^\p{Ll}/u.test(item.label)) return false;
  if (item.types.some((t) => CREATIVE_WORK.has(t)) && !/^(entertainment|tech)$/.test(section)) return false;
  if (!name.includes(" ") && fold(item.label) !== fold(name) && item.links < FAMOUS) return false;
  if (kindOf(item) !== "person") return true;
  // A person: their full name as Wikidata writes it, and a description that fits the story or a famous, unique name.
  const words = name.split(" ");
  if (words.length < 2 || SMALL.has(words[0]!.toLowerCase())) return false;
  // A royal title matched as an alias must be famous and have their own name in the story: "Princess of Wales" is
  // Catherine in a story that says "Catherine", never Diana.
  if (fold(item.label) !== fold(name)) {
    const own = fold(item.label.split(/[ ,]/)[0] ?? "");
    return ROYAL_NAME.test(name) && item.links >= FAMOUS_PERSON && own.length >= 4 && storyStems.has(stem(own));
  }
  const role = ROLE_BY_SECTION.some(([sections, roles]) => sections.test(section) && roles.test(item.description));
  return shared > 0 || role || (humans === 1 && item.links >= FAMOUS_PERSON);
}

/**
 * The named things in a story, most mentioned first, each matched to the Wikidata item that clearly fits it.
 * A name Wikidata knows covers the shorter names inside it, matched or not: "James Bond" is never "Bond".
 */
export async function storyEntities(story: Story, cache: ImageCache): Promise<Entity[]> {
  const mentions = storyNames(story);
  const items = await wikidataItems([...mentions.keys()], cache);
  const text = [...storyTitles(story), ...story.items.map((i) => `${i.caption ?? ""} ${i.source.ai_input_allowed ? i.summary : ""}`)].join(" ");
  const storyStems = new Set(fold(text).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4).map(stem));
  const australian = AUSTRALIAN_SECTIONS.test(story.section);
  const found: Entity[] = [];
  const known: string[] = [];
  const names = [...mentions.keys()].sort((a, b) => b.split(" ").length - a.split(" ").length);
  for (const name of names) {
    if (known.some((longer) => new RegExp(`(^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`).test(longer))) continue;
    const all = items.get(name) ?? [];
    if (all.length) known.push(name);
    const humans = all.filter((i) => i.types.includes(HUMAN)).length;
    const localChoice = all.some(inAustralia);
    // A one-word family name ("Trump", "Albanese") means a person the headline names by surname: only a place of that
    // name, a famous thing or a business ("Tesla", "Myer") may stand for it, never an obscure thing sharing the word
    // (Hogarth's pug for "Trump").
    const surname = !name.includes(" ") && all.some((i) => i.types.includes(FAMILY_NAME));
    const ranked = all
      .map((item) => ({ item, ...fit(item, name, storyStems, australian, localChoice) }))
      .filter((r) => eligible(r.item, name, r.shared, story.section, humans, storyStems))
      .filter((r) => !surname || kindOf(r.item) === "place" || r.item.links >= FAMOUS || r.item.logo || BUSINESS.test(r.item.description))
      // One word is risky ("Millennium", a hamlet in North Carolina): it must fit the story, be famous, or be an
      // Australian place or organisation in an Australian story.
      .filter((r) => name.includes(" ") || r.shared > 0 || r.item.links >= FAMOUS || (australian && (inAustralia(r.item) || AUSTRALIAN_WORDS.test(r.item.description))))
      .sort((a, b) => b.score - a.score);
    const [best, next] = ranked;
    if (!best || best.score < MIN_FIT || (next && best.score - next.score < CLEAR_LEAD)) continue;
    found.push({ name, item: best.item, kind: kindOf(best.item), mentions: mentions.get(name)! });
  }
  return found.sort((a, b) => Number(isBroad(a)) - Number(isBroad(b)) || b.mentions - a.mentions);
}

/** A state, country or continent: only a vague picture of any story. */
export function isBroad(entity: Entity): boolean {
  return BROAD.test(entity.item.description);
}

/**
 * The item's own photo from Commons, free-licensed. A person's photo is only ever their own item's photo, and the
 * notorious are not shown.
 */
/**
 * The logos of the companies, products and teams the story is about (Wikidata's logo, a Commons file), most named
 * first. Owner, 21 Nov 2026: a photo first, the logo only when no photo is found. A logo stands for the story, so it
 * must be named in two report headlines (or the written one), and never a political party's: that takes a side.
 */
export async function entityLogos(entities: Entity[], cache: ImageCache): Promise<{ entity: Entity; photo: Photo }[]> {
  const wanted = entities
    .filter((e) => e.kind === "thing" && e.item.logo && e.mentions >= LOGO_MENTIONS && !isParty(e.item))
    .sort((a, b) => b.mentions - a.mentions);
  const files = await findFiles(new Map(wanted.map((e) => [e.item.logo!, e.item.label])), cache, true);
  return wanted.flatMap((e) => {
    const photo = files.get(e.item.logo!);
    return photo ? [{ entity: e, photo: { ...photo, kind: "named" as const, subject: e.item.label, title: `${e.item.label} logo`, description: e.item.description, entity: e.item.id, standIn: true } }] : [];
  });
}

export async function entityPhotos(entities: Entity[], cache: ImageCache, now: Date): Promise<Map<Entity, Photo>> {
  const wanted = entities.filter((e) => e.item.image && !(e.kind === "person" && notToShow(e.item.label, e.item.description, now.getFullYear())));
  const files = await findFiles(new Map(wanted.map((e) => [e.item.image!, e.item.label])), cache);
  const out = new Map<Entity, Photo>();
  for (const e of wanted) {
    const photo = files.get(e.item.image!);
    if (!photo) continue;
    out.set(e, { ...photo, kind: "named", subject: e.item.label, title: e.item.label, about: e.item.description, description: e.item.description, entity: e.item.id, ...(e.kind === "person" ? { person: true } : {}) });
  }
  return out;
}
