import { USER_AGENT } from "../lib/http.js";
import type { ImageCache } from "./cache.js";
import { commonsPhoto, META_FIELDS, NOT_A_PHOTO, plainText, THUMB_WIDTH, yearTaken, type Photo } from "./wikimedia.js";

const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const OPENVERSE_API = "https://api.openverse.org/v1/images/";
const TIMEOUT_MS = 20_000;
const RESULTS = 10;
const MIN_WIDTH = 800;

/**
 * A found photo of a different event would mislead next to this story (a protest photo on a shooting story), so
 * pictures whose titles describe an incident or show people at one are skipped; places, buildings and things remain.
 */
const EVENT_PHOTO =
  /\b(conferences?|(leaders'?|G\d+|climate|peace|NATO|APEC|ASEAN|Quad|trade) summits?|COP ?\d+|forums?|protests?|protesters?|demonstrations?|demonstrators?|manifestations?|manifestants?|rally|rallies|riots?|funerals?|vigils?|victims?|killed|dead|deaths?|corpses?|bod(y|ies)|murders?|massacre|shootings?|attacks?|(air)?strikes?|bomb(s|ed|ings?)?|missiles?|shelling|explosions?|destroyed|damaged?|ruins|rubble|debris|collapsed?|war|battle|injured|wounded|blood|arrests?|arrested|mugshot|crash(es|ed)?|wreck(age)?|accidents?|hostages?|executions?|terror(ism|ist)?|aftermath|cremation|storming|stormed|insurrection|mob|marathon|parade|sponsors?|ceremony|celebrations?|vs|versus)\b/i;

/** Searches are for places and things; a picture of a particular person could be taken for someone in the story. */
const PERSON_PHOTO =
  /\b(man|men|woman|women|boy|girls?|child(ren)?|kids?|portrait|headshot|selfie|judge|senator|minister|president|mayor|officer|actor|actress|singer|speaking|speech|interview|meets|meeting|visits?|visiting|advocate|lawyer|expert|member)\b/i;

/** A place, club or object, so "Golden Boot" and "Sydney Cricket Ground" are not read as people's names. */
const NOT_A_PERSON =
  /\b(house|ground|stadium|hospital|bridge|river|park|building|centre|center|tower|airport|beach|bay|street|road|oval|arena|court|club|university|school|station|cathedral|church|palace|castle|museum|library|hall|square|garden|gardens|range|island|mountain|lake|harbour|harbor|opera|mine|port|wharf|pier|dam|reef|valley|gate|wall|memorial|monument|trophy|medal|award|boot|cup|ball|fc|afc|rfc|bank|market|office|zealand|wales|york|headquarters|software|exchange|entrance|terminal|campus|hotel|store|shop|coast|town|city|creek|hills?|springs|falls|heads|point|county|shire|district|village|forest|desert|peninsula|cape|police|council|government|parliament|assembly|commission|services?|force|department|authority|party|army|navy|corporation|group|association|federation|league)\b/i;
/** The parenthetical Wikipedia adds to a person ("Grant Anderson (rugby league)"), not "(cropped)" or "(stadium)". */
const PERSON_ROLE =
  /\([^)]*\b(rugby|league|union|footballer|football|soccer|cricket|cricketer|basketball|tennis|golf|golfer|athlete|player|coach|actor|actress|singer|musician|politician|minister|journalist|comedian|writer|author|scientist|born|australian|american|british|english|french|german|italian|spanish|irish|scottish|welsh|zealand)\b[^)]*\)/i;
/** A second word that is never a surname ("House of Commons"). */
const SMALL_NAME = new Set(["of", "the", "and", "de", "van", "von", "da", "del", "bin", "al", "le", "la", "du"]);

/**
 * A title that names a person ("Kalyn Ponga", "Grant Anderson (rugby league)", "Jensen huang stanford 2026-04-30"),
 * or null when it names a place or thing. Commons often writes the surname in lowercase. A third Title Case word
 * is a place or a thing ("Sydney Swans Training", "Cape Breton Island"), not another person.
 */
export function personShown(title: string): string | null {
  const base = title.replace(/^File:/i, "").replace(/\.(jpe?g|png|webp)$/i, "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
  const match = base.match(/^(\p{Lu}[\p{L}'’.-]{1,24})\s+(\p{L}[\p{L}'’.-]{1,24})(.*)$/u);
  if (!match) return null;
  const secondRaw = match[2]!;
  if (SMALL_NAME.has(secondRaw.toLowerCase())) return null;
  const name = `${match[1]} ${secondRaw.charAt(0).toUpperCase()}${secondRaw.slice(1)}`;
  const rest = (match[3] ?? "").trim();
  if (NOT_A_PERSON.test(name) || NOT_A_PERSON.test(secondRaw)) return null;
  if (/^\p{Lu}/u.test(rest) && !/^\d{4}\b/.test(rest) && !PERSON_ROLE.test(rest)) return null;
  if (/^\p{Ll}/u.test(secondRaw) || rest === "" || /^\d{4}\b/.test(rest) || PERSON_ROLE.test(rest)) return name;
  return null;
}

/** Two or three Title Case words that name a person, not a place ("Mary Anne Smith", not "Sydney Cricket Ground"). */
export function isPersonName(name: string): boolean {
  const base = name.replace(/\s*\([^)]*\)\s*$/, "").trim();
  if (!base || NOT_A_PERSON.test(base)) return false;
  return /^\p{Lu}[\p{L}'’.-]{1,24}(?:\s+\p{Lu}[\p{L}'’.-]{1,24}){1,2}$/u.test(base);
}

function nameIn(name: string, text: string): boolean {
  const words = name.toLowerCase().split(/\s+/).filter((w) => w.length >= 4);
  const need = words.length ? words : [name.toLowerCase()];
  const lower = text.toLowerCase();
  return need.every((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower));
}

/**
 * A photo that must not illustrate this story. A Commons or Openverse search is never a person. A Wikipedia lead
 * image is a person only when this story's own words name them.
 */
export function otherPerson(photo: { subject: string; title?: string; kind?: Photo["kind"] }, text: string): boolean {
  if (photo.kind !== "named") {
    for (const raw of [photo.title, photo.subject]) if (raw && personShown(raw)) return true;
    return false;
  }
  const name = personShown(photo.subject) ?? (isPersonName(photo.subject) ? photo.subject.replace(/\s*\([^)]*\)\s*$/, "").trim() : null);
  return Boolean(name && !nameIn(name, text));
}

/** Old photos, scans and generated images: a 1927 team photo or a scanned catalogue isn't a file photo of today. */
const NOT_CURRENT =
  /\bc?(1[0-8]\d\d|19[0-8]\d)\b|\b(LOC|DALL|Midjourney|Stable Diffusion|AI[- ]generated|catalogue|catalog|page|scan(ned)?|poster|leaflet|brochure|advertisement|newspaper|magazine|cover|screenshot|ranking|graph|table|statistics|infographic|illustration|drawing|painting|engraving|lithograph|postcard|stamp|Wellcome)\b/i;

/** Found photos taken before this year look dated next to today's news (a 1955 football match); undated ones are kept. */
const OLDEST_YEAR = 2005;

const STOP = new Set(["the", "and", "of", "in", "on", "at", "for", "with", "from", "a", "an", "to", "by"]);

function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * The query is in the photo's own words: its file name, description, categories or tags. One word of a two-word name
 * is not enough; a longer search ("honey bee hive") may miss one word. Whether the photo suits the story is then
 * judged by the picture model.
 */
function relevant(query: string, text: string): boolean {
  const words = fold(query).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !STOP.has(w));
  const have = new Set(fold(text).split(/[^\p{L}\p{N}]+/u));
  const hit = (word: string) => have.has(word) || have.has(`${word}s`) || (word.endsWith("s") && have.has(word.slice(0, -1)));
  const need = words.length <= 2 ? words.length : words.length - 1;
  return words.length > 0 && words.filter(hit).length >= need;
}

/** A file or photo title as a caption: "File:Walhalla Victoria 20240722 112153.jpg" → "Walhalla Victoria". */
export function captionFromTitle(title: string, max = 90): string {
  const text = title
    .replace(/^File:/, "")
    .replace(/\.(jpe?g|png|webp|tiff?|gif)$/i, "")
    .replace(/\s*-\s*geograph\.org\.uk.*$/i, "")
    .replace(/\(\d{6,}\)/g, "")
    .replace(/[_]+/g, " ")
    .replace(/\b(IMG|DSC|DSCF|P)\s?\d+\b/gi, "")
    .replace(/\b\d{6,}\b/g, "")
    .replace(/\b\d{1,3}\b(?=\s*$)/, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,.\-–]+|[\s,.\-–(]+$/g, "")
    .trim();
  return text.length > max ? `${text.slice(0, max - 3)}…` : text;
}

function usableTitle(query: string, title: string, about = ""): boolean {
  const text = title.replace(/_/g, " ");
  // A search is for a place or a thing. A file that names a person is never used, even when the query was their name.
  return !NOT_A_PHOTO.test(text) && !EVENT_PHOTO.test(text) && !PERSON_PHOTO.test(text) && !NOT_CURRENT.test(text) && relevant(query, `${text} ${about}`) && !personShown(text);
}

/** Description and categories, minus the housekeeping categories every file has. */
const ABOUT_LIMIT = 600;
function commonsAbout(meta: any): string {
  const description = plainText(meta?.ImageDescription?.value ?? "");
  const categories = plainText(meta?.Categories?.value ?? "")
    .split("|")
    .filter((c) => c && !/\b(CC[- ]BY|GFDL|license|licence|uploaded|files? (by|from|with)|taken with|pages? with|media (needing|missing)|self-published|PD[- ]|Pictures by|Photographs by|Quality images|Valued images|Featured pictures)\b/i.test(c));
  return `${description} ${categories.join(" ")}`.replace(/\s+/g, " ").trim().slice(0, ABOUT_LIMIT);
}

/** Every content word of a suggested search must appear in this story, so a neighbour's subject cannot be searched. */
export function groundedQuery(query: string, text: string): boolean {
  const words = fold(query).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4 && !STOP.has(w));
  if (!words.length) return false;
  const have = fold(text);
  return words.every((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(have));
}

/** A query that asks for an incident or a person would find the wrong kind of picture whatever the filters. */
export function usableQuery(query: string): boolean {
  return !EVENT_PHOTO.test(query) && !PERSON_PHOTO.test(query) && !/\b(police|polic[ií]a)\b.*\b(tape|line)\b/i.test(query);
}

/**
 * Several good results per search, so a story whose first choice another story already shows takes the next photo
 * of the same thing rather than a weaker kind of picture. Landscape pictures fill the 16:9 card, so they come first.
 */
const KEEP = 5;
function best(photos: Photo[]): Photo[] {
  return [...photos.filter((p) => p.width >= p.height), ...photos.filter((p) => p.width < p.height)].slice(0, KEEP);
}

/** The host refused us (HTTP 429, or 403 from Openverse's anonymous limit): stop searching it for the rest of this edition. */
class SlowDown extends Error {}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 429 || res.status === 403) throw new SlowDown(`${new URL(url).host} refused (${res.status})`);
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  return res.json();
}

/** Photos Commons reviewers have judged well made: preferred, since they are sharper and better framed. */
const REVIEWED = ["Category:Quality images", "Category:Valued images", "Category:Featured pictures on Wikimedia Commons"];

/** Wikimedia Commons file search: large bitmaps, reviewed photos first, otherwise in the search engine's ranking order. */
async function commonsSearch(query: string): Promise<Photo[]> {
  const params = new URLSearchParams({
    action: "query", format: "json", formatversion: "2", generator: "search", gsrnamespace: "6", gsrlimit: String(RESULTS),
    gsrsearch: `${query} filetype:bitmap filew:>${MIN_WIDTH - 1}`, prop: "imageinfo|categories", iiprop: "url|extmetadata|mime|size",
    iiurlwidth: String(THUMB_WIDTH), iiextmetadatafilter: `${META_FIELDS}|DateTimeOriginal|ImageDescription|Categories`, iiextmetadatalanguage: "en", clcategories: REVIEWED.join("|"), cllimit: "max",
  });
  const body = await getJson(`${COMMONS_API}?${params}`);
  const pages = ((body.query?.pages ?? []) as any[]).sort((a, b) => Number(!!b.categories?.length) - Number(!!a.categories?.length) || a.index - b.index);
  const photos: Photo[] = [];
  for (const p of pages) {
    const about = commonsAbout(p.imageinfo?.[0]?.extmetadata);
    if (!usableTitle(query, p.title, about) || (yearTaken(p.imageinfo?.[0]) ?? OLDEST_YEAR) < OLDEST_YEAR) continue;
    const photo = commonsPhoto(captionFromTitle(p.title), "search", p.imageinfo?.[0]);
    if (photo) photos.push({ ...photo, title: captionFromTitle(p.title, 300), about });
  }
  return best(photos);
}

const OPENVERSE_LICENCE: Record<string, string> = { by: "CC BY", "by-sa": "CC BY-SA", cc0: "CC0", pdm: "Public domain" };

/**
 * Openverse (openly licensed photos from Flickr and other collections). Only licences that allow changes and any use;
 * Commons results are skipped since Commons was searched first.
 */
async function openverseSearch(query: string): Promise<Photo[]> {
  const params = new URLSearchParams({ q: query, license_type: "commercial,modification", page_size: String(RESULTS), mature: "false" });
  const body = await getJson(`${OPENVERSE_API}?${params}`);
  const photos: Photo[] = [];
  for (const r of (body.results ?? []) as any[]) {
    const licence = OPENVERSE_LICENCE[r.license];
    if (!licence || r.source === "wikimedia" || !r.url?.startsWith("https://") || !r.foreign_landing_url) continue;
    const about = ((r.tags ?? []) as { name?: string }[]).map((t) => t.name ?? "").filter(Boolean).join(" ").slice(0, ABOUT_LIMIT);
    if ((r.width ?? 0) < MIN_WIDTH || !r.height || !usableTitle(query, r.title ?? "", about)) continue;
    // Flickr serves the same photo at 640 px with a "_z" suffix in place of the 1024 px "_b".
    const small = /_b\.jpg$/.test(r.url) ? r.url.replace(/_b\.jpg$/, "_z.jpg") : null;
    const scale = small ? 640 / r.width : 1;
    photos.push({
      subject: captionFromTitle(r.title),
      title: captionFromTitle(r.title, 300),
      about,
      kind: "search",
      src: small ?? r.url,
      large: small ? r.url : undefined,
      width: Math.round(r.width * scale),
      height: Math.round(r.height * scale),
      originalWidth: r.width,
      originalHeight: r.height,
      artist: (r.creator ?? "").slice(0, 60) || "Unknown photographer",
      licence: r.license_version && r.license !== "cc0" && r.license !== "pdm" ? `${licence} ${r.license_version}` : licence,
      via: r.source === "flickr" ? "Flickr" : r.provider ?? r.source,
      page: r.foreign_landing_url,
    });
  }
  return best(photos);
}

/**
 * Searches each edition may make. Commons and Openverse both limit how fast anonymous clients may search, so a cold
 * start (empty cache) is spread over a few hourly editions; after that most answers come from the cache.
 */
export interface SearchBudget {
  commons: number;
  openverse: number;
  /** No new searches after this time (ms since 1970): a slow search host must not hold up the edition. */
  until: number;
}

/** Pause between Commons searches; Wikimedia asks API clients to make requests one at a time. */
const COMMONS_GAP_MS = 250;

/**
 * Searches Commons, then (budget allowing) Openverse, for one query: the best few photos, best first. Answers,
 * including "nothing found", are cached for a week; a failure or an exhausted budget is not cached, so the next
 * edition tries again. Until a query is searched again, its single answer from before lists were kept still counts.
 */
export async function searchPhotos(query: string, cache: ImageCache, budget: SearchBudget): Promise<Photo[]> {
  if (!usableQuery(query)) return [];
  const key = `search6:${fold(query)}`;
  if (cache.has(key)) return cache.get<Photo[]>(key) ?? [];
  const old = cache.get<Photo | null>(`search2:${fold(query)}`);
  const before = old ? [old] : [];
  if (budget.commons <= 0 || Date.now() > budget.until) return before;
  try {
    budget.commons--;
    await new Promise((r) => setTimeout(r, COMMONS_GAP_MS));
    let photos = await commonsSearch(query);
    // Commons first. Openverse (Flickr and other free collections) is the second place we look, for the same hint.
    // A timeout skips this query. Only a rate limit stops Openverse for the rest of the edition.
    if (!photos.length && budget.openverse > 0 && Date.now() < budget.until) {
      budget.openverse--;
      try {
        photos = await openverseSearch(query);
      } catch (err) {
        if (err instanceof SlowDown) budget.openverse = 0;
        console.log(`Openverse search failed for "${query}": ${err instanceof Error ? err.message : err}`);
      }
    }
    cache.set(key, photos);
    return photos;
  } catch (err) {
    if (err instanceof SlowDown) {
      if (err.message.startsWith("commons")) budget.commons = 0;
      else budget.openverse = 0;
    }    console.log(`Photo search failed for "${query}": ${err instanceof Error ? err.message : err}`);
    return before;
  }
}
