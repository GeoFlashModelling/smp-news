import { readFile } from "node:fs/promises";
import { USER_AGENT } from "../lib/http.js";
import type { Story } from "../lib/stories.js";
import type { ImageCache } from "./cache.js";
import { photoScores } from "./clip.js";
import { policeOf } from "./standin.js";
import { isBroad, type Entity } from "./wikidata.js";
import { findFiles, notAPhotoFile, type Photo } from "./wikimedia.js";

/**
 * Owner, 21 Nov 2026: every story gets a related photo, not necessarily one of the event. A story with no photo of
 * what it names takes a photo of its topic (an AI story a data centre, a cricket story a cricket ground), else of the
 * place it is about (Sydney, then New South Wales). Each is a pool of free photos from Wikimedia Commons categories,
 * which people sort by hand, so a pool holds what its name says; stories on the same topic or place take different
 * files. A related photo is vague on purpose: no headline-word rule, no picture model and no photo check apply.
 * CLIP only checks that it shows its topic or place and is not a portrait, a map or a page of text.
 */
export interface Pool {
  /** Shown as the photo's subject ("Cricket", "Sydney"). */
  subject: string;
  /** Commons categories, without "Category:". */
  categories: string[];
  /** What CLIP must see in the photo. */
  looks: string;
}

interface Topic {
  subject: string;
  words: RegExp;
  categories: string[];
  looks: string;
}

/** Sport first: "Swans prepare for AFLW final" is a football story before it is a Sydney one. */
const TOPICS: Topic[] = [
  { subject: "Australian rules football", words: /\b(AFLW?|footy|Brownlow)\b/, categories: ["Australian rules football matches", "Melbourne Cricket Ground"], looks: "a photo of an Australian rules football match" },
  { subject: "Rugby league", words: /\b(NRLW?|rugby league|State of Origin)\b/i, categories: ["Rugby league matches"], looks: "a photo of a rugby match" },
  { subject: "Rugby union", words: /\b(rugby|Wallabies|Wallaroos|All Blacks|Super Rugby)\b/i, categories: ["Rugby union matches"], looks: "a photo of a rugby match" },
  { subject: "Cricket", words: /\b(cricket|Ashes|Big Bash|BBL|WBBL|wickets?|Sheffield Shield)\b/i, categories: ["Test cricket", "Cricket matches", "Melbourne Cricket Ground"], looks: "a photo of a cricket match" },
  { subject: "Football", words: /\b(soccer|A-League|Socceroos|Matildas|Premier League|FIFA|World Cup|Champions League)\b/i, categories: ["Association football matches"], looks: "a photo of a soccer match" },
  { subject: "Tennis", words: /\b(tennis|ATP|WTA|Wimbledon|Australian Open|US Open|Roland Garros)\b/i, categories: ["Tennis courts", "Tennis matches"], looks: "a photo of a tennis court" },
  { subject: "Golf", words: /\b(golf(er)?|PGA|LIV)\b/i, categories: ["Golf courses in Australia"], looks: "a photo of a golf course" },
  { subject: "Motor racing", words: /\b(F1|Formula (1|One)|Grand Prix|Supercars|MotoGP|Bathurst)\b/i, categories: ["Formula One cars"], looks: "a photo of a racing car" },
  { subject: "Basketball", words: /\b(NBA|NBL|WNBA|basketball|Boomers|Opals)\b/i, categories: ["Basketball matches"], looks: "a photo of a basketball game" },
  { subject: "Netball", words: /\b(netball|Super Netball)\b/i, categories: ["Netball"], looks: "a photo of a netball game" },
  { subject: "Horse racing", words: /\b(Melbourne Cup|Cox Plate|Caulfield|Randwick|Flemington|jockeys?|racehorses?|horse racing)\b/i, categories: ["Horse racing in Australia"], looks: "a photo of a horse race" },
  { subject: "Cycling", words: /\b(cycling|cyclists?|Tour de France)\b/i, categories: ["Road bicycle racing"], looks: "a photo of a bicycle race" },
  { subject: "Swimming", words: /\b(swimm(ing|ers?))\b/i, categories: ["Swimming competitions"], looks: "a photo of a swimming race" },
  { subject: "Olympic Games", words: /\b(Olympics?|Olympians?|Paralympics?|Paralympians?|Commonwealth Games)\b/i, categories: ["Olympic stadiums"], looks: "a photo of a sports stadium" },
  { subject: "Artificial intelligence", words: /\b(AI|A\.I\.|[Aa]rtificial [Ii]ntelligence|[Cc]hatbots?|ChatGPT|OpenAI|Anthropic|[Mm]achine learning|Nvidia|[Ss]emiconductors?|[Cc]hipmakers?|[Dd]ata cent(re|er)s?)\b/, categories: ["Data centers", "Server rooms"], looks: "a photo of computer servers in a data centre" },
  { subject: "Technology", words: /\b(tech|technology|software|smartphones?|iPhone|Apple|Google|Microsoft|Meta|cyber ?(attack|security)|hackers?|hacked|data breach(es)?)\b/i, categories: ["Computer hardware"], looks: "a photo of computers or electronics" },
  { subject: "Video games", words: /\b(video games?|gaming|gamers?|PlayStation|Xbox|Nintendo|Grand Theft Auto|GTA)\b/i, categories: ["Game controllers"], looks: "a photo of a video game controller" },
  { subject: "Space", words: /\b(NASA|SpaceX|rockets?|astronauts?|space station|ISS|satellites?|spacecraft)\b/i, categories: ["Rocket launches"], looks: "a photo of a rocket launch" },
  { subject: "Share market", words: /\b(ASX|shares?|stocks?|sharemarket|share market|Wall Street|S&P|Dow|Nasdaq|investors?|IPO|initial public offering|listing)\b/i, categories: ["Stock exchanges", "New York Stock Exchange", "Australian Securities Exchange"], looks: "a photo of a stock exchange" },
  { subject: "Cryptocurrency", words: /\b(bitcoin|crypto(currency|currencies)?|blockchain)\b/i, categories: ["Bitcoin"], looks: "a photo of bitcoin coins" },
  { subject: "Economy", words: /\b(interest rates?|Reserve Bank|RBA|inflation|economy|economic|recession|GDP|cost of living|Treasurer|tax(es)?|budget|banks?)\b/i, categories: ["Banknotes of Australia", "Reserve Bank of Australia"], looks: "a photo of money" },
  { subject: "Housing", words: /\b(housing|house prices?|property|rents?|renters|rental|mortgages?|home ?owners?|real estate|homelessness|homes)\b/i, categories: ["Houses in Australia"], looks: "a photo of houses" },
  { subject: "Retail", words: /\b(retail(ers?)?|shoppers?|shopping|supermarkets?|Coles|Woolworths|Aldi|grocer(y|ies)|consumers?)\b/i, categories: ["Supermarket shelves", "Supermarkets in Australia"], looks: "a photo of a supermarket" },
  { subject: "Work", words: /\b(jobs?|workers?|workplace|unemployment|wages?|unions?|industrial action|employ(ers?|ees?|ment)|workforce)\b/i, categories: ["Construction workers"], looks: "a photo of people at work" },
  { subject: "Mining", words: /\b(mining|miners?|mines?|iron ore|lithium|coal|BHP|Rio Tinto|Fortescue|critical minerals)\b/i, categories: ["Mining in Australia", "Mines in Australia"], looks: "a photo of a mine" },
  { subject: "Energy", words: /\b(energy|electricity|power (prices|bills?|grid|stations?|network)|renewables?|solar|wind farms?|batter(y|ies)|hydrogen|transmission lines?|blackouts?|nuclear)\b/i, categories: ["Electricity pylons", "Wind farms in Australia", "Solar panels"], looks: "a photo of power lines, wind turbines or solar panels" },
  { subject: "Oil and gas", words: /\b(oil|petrol|fuel|OPEC|crude|LNG|gas (prices|supply|field|project))\b/i, categories: ["Oil refineries"], looks: "a photo of an oil refinery" },
  { subject: "Farming", words: /\b(farm(s|ers?|ing)?|agricultur(e|al)|ag|crops?|harvest|livestock|cattle|sheep|wheat|grain|dairy|graziers?|biosecurity)\b/i, categories: ["Agriculture in Australia", "Farms in Australia", "Wheat fields"], looks: "a photo of farmland" },
  { subject: "Climate", words: /\b(climate|emissions|carbon|net zero|global warming|COP\d*)\b/i, categories: ["Solar panels", "Wind farms in Australia"], looks: "a photo of solar panels or wind turbines" },
  { subject: "Bushfire", words: /\b(bush ?fires?|wildfires?|grass fires?|fire danger|fire ban|blazes?|firefighters?|backburning)\b/i, categories: ["Bushfires in Australia"], looks: "a photo of a bushfire" },
  { subject: "Flood", words: /\b(floods?|flooding|flash flood|floodwaters?)\b/i, categories: ["Floods in Australia"], looks: "a photo of a flood" },
  { subject: "Storm", words: /\b(storms?|thunderstorms?|cyclones?|hail|lightning|severe weather|weather warning|heatwaves?|heat wave|rainfall|downpour|Bureau of Meteorology|BOM)\b/i, categories: ["Thunderstorms", "Cumulonimbus clouds"], looks: "a photo of storm clouds" },
  { subject: "Drought", words: /\b(drought|dry spell|water restrictions)\b/i, categories: ["Drought"], looks: "a photo of dry land" },
  { subject: "Health", words: /\b(hospitals?|health|patients?|doctors?|nurses?|surgery|surgeons?|medical|medicine|disease|virus|vaccines?|cancer|GPs?|Medicare|emergency department|ambulances?|paramedics?|Ebola|births?)\b/i, categories: ["Hospitals", "Ambulances in Australia"], looks: "a photo of a hospital or an ambulance" },
  { subject: "Science", words: /\b(scientists?|researchers?|research|study|studies|discovery|laborator(y|ies)|CSIRO|mathematic(s|ians?)|proof)\b/i, categories: ["Laboratories"], looks: "a photo of a science laboratory" },
  { subject: "Education", words: /\b(schools?|students?|teachers?|education|classrooms?|principals?|NAPLAN|universit(y|ies)|TAFE|campus|college)\b/i, categories: ["Classrooms", "Schools in Australia", "Universities"], looks: "a photo of a school or university" },
  { subject: "Air travel", words: /\b(airlines?|flights?|airports?|Qantas|Jetstar|Virgin Australia|aviation|aircraft|planes?|passengers?|airspace)\b/i, categories: ["Qantas", "Airliners"], looks: "a photo of a passenger airliner" },
  { subject: "Rail", words: /\b(trains?|rail(way)?|metro|trams?|light rail)\b/i, categories: ["Rail transport in Australia"], looks: "a photo of a train" },
  { subject: "Shipping", words: /\b(ports?|shipping|cargo|container ships?|freight|exports?|imports?|tariffs?|trade deals?)\b/i, categories: ["Container terminals", "Container ships"], looks: "a photo of a container port or ship" },
  { subject: "Roads", words: /\b(roads?|traffic|highways?|motorways?|freeways?|motorists?|tolls?|speed cameras?|boat ramp)\b/i, categories: ["Roads in Australia"], looks: "a photo of a road" },
  { subject: "Cars", words: /\b(EVs?|electric vehicles?|car ?makers?|Tesla|Toyota|BYD|Hyundai|Honda|Ford|Mazda|Kia|carmaker|new car|car review|SUV|ute|recalls?)\b/i, categories: ["Automobiles in Australia"], looks: "a photo of a car" },
  { subject: "Defence", words: /\b(defen[cs]e force|ADF|military|army|navy|air force|troops|soldiers|submarines?|AUKUS|warships?|frigates?)\b/i, categories: ["Ships of the Royal Australian Navy"], looks: "a photo of a navy ship" },
  { subject: "Courts", words: /\b(courts?|judges?|trials?|inquests?|lawsuits?|sued|suing|tribunal|jury|appeal|class action|magistrates?|convict(ed|ion))\b/i, categories: ["Courthouses"], looks: "a photo of a courthouse building" },
  { subject: "Film", words: /\b(films?|movies?|cinemas?|box office|Oscars?|Hollywood|actors?|actress)\b/i, categories: ["Cinemas in Australia", "Cinemas in Sydney", "Cinemas in Melbourne"], looks: "a photo of a cinema" },
  { subject: "Music", words: /\b(music|concerts?|albums?|singers?|bands?|rappers?|festival|Grammys?|ARIA)\b/i, categories: ["Concerts"], looks: "a photo of a concert stage" },
  { subject: "Television", words: /\b(TV|television|streaming|Netflix|Foxtel|Binge|reality show|series|season)\b/i, categories: ["Television cameras"], looks: "a photo of a television camera" },
  { subject: "Books and art", words: /\b(books?|novels?|authors?|writers?|publish(er|ing)|librar(y|ies)|literary|painting|artists?|gallery|auction|museum)\b/i, categories: ["Libraries in Australia"], looks: "a photo of books or a library" },
  { subject: "Food", words: /\b(food|restaurants?|chefs?|cafes?|coffee|recipes?|dining|wine|beer|strawberr(y|ies))\b/i, categories: ["Restaurants in Australia", "Food"], looks: "a photo of food" },
  { subject: "Wildlife", words: /\b(wildlife|koalas?|kangaroos?|sharks?|whales?|dolphins?|crocodiles?|snakes?|birds?|species|endangered|animals?|zoo|lions?|insects?)\b/i, categories: ["Animals of Australia", "Kangaroos"], looks: "a photo of an animal" },
  { subject: "Coast", words: /\b(beach(es)?|surf(ing|ers?)?|reef|ocean|coast(al|line)?|lifesavers?)\b/i, categories: ["Beaches of Australia"], looks: "a photo of a beach" },
  { subject: "Tourism", words: /\b(tourism|tourists?|travel(lers?)?|holidays?|cruise)\b/i, categories: ["Tourists"], looks: "a photo of tourists" },
];

/** Politics: the parliament of the state the story is about, else Parliament House in Canberra. */
const POLITICS = /\b(parliament|government|ministers?|premier|MPs?|senate|senators?|legislation|legislative|bill|elections?|polls?|polling|voters?|vote|campaign|Labor|Liberals?|Coalition|Greens|One Nation|Nationals|Teals?|opposition|Prime Minister|PM|Albanese|cabinet)\b/i;
const FEDERAL = /\b(federal|Canberra|Albanese|Prime Minister|PM|senate|senators?|Commonwealth)\b/i;
const PARLIAMENT: Record<string, { subject: string; categories: string[] }> = {
  WA: { subject: "Parliament House, Perth", categories: ["Parliament House, Perth"] },
  NSW: { subject: "Parliament House, Sydney", categories: ["Parliament House, Sydney"] },
  VIC: { subject: "Parliament House, Melbourne", categories: ["Parliament House, Melbourne"] },
  QLD: { subject: "Parliament House, Brisbane", categories: ["Parliament House, Brisbane"] },
  SA: { subject: "Parliament House, Adelaide", categories: ["Parliament House, Adelaide"] },
  TAS: { subject: "Parliament House, Hobart", categories: ["Parliament House, Hobart"] },
  NT: { subject: "Parliament House, Darwin", categories: ["Parliament House, Darwin"] },
  ACT: { subject: "Parliament House, Canberra", categories: ["Parliament House, Canberra"] },
  NZ: { subject: "New Zealand Parliament", categories: ["New Zealand Parliament Buildings", "Parliament House, Wellington"] },
};
/** A story's own state or New Zealand, when it names no place with photos. */
const HOME: Record<string, { subject: string; categories: string[] }> = {
  WA: { subject: "Western Australia", categories: ["Landscapes of Western Australia"] },
  NSW: { subject: "New South Wales", categories: ["Skylines of Sydney", "Landscapes of New South Wales"] },
  VIC: { subject: "Victoria", categories: ["Skylines of Melbourne"] },
  QLD: { subject: "Queensland", categories: ["Skylines of Brisbane", "Landscapes of Queensland"] },
  SA: { subject: "South Australia", categories: ["Skylines of Adelaide", "Landscapes of South Australia"] },
  TAS: { subject: "Tasmania", categories: ["Landscapes of Tasmania"] },
  NT: { subject: "Northern Territory", categories: ["Landscapes of the Northern Territory"] },
  ACT: { subject: "Canberra", categories: ["Parliament House, Canberra"] },
  NZ: { subject: "New Zealand", categories: ["Landscapes of New Zealand"] },
};

/** Every topic, parliament and home-state pool: built once into `POOL_FILE` by `npm run build-pools`. */
export function fixedPools(): Pool[] {
  return [
    ...TOPICS.map((t) => ({ subject: t.subject, categories: t.categories, looks: t.looks })),
    ...Object.values(PARLIAMENT).map((p) => ({ ...p, looks: "a photo of a parliament building" })),
    ...Object.values(HOME).map((h) => ({ ...h, looks: `a landscape photo of ${h.subject}` })),
  ];
}

/** The story's own words for topic matching: its headlines and our written headline. */
function storyText(story: Story): string[] {
  return [story.writeup?.summary?.headline ?? "", ...story.items.map((i) => i.title)].filter(Boolean);
}

/** Topics the story's headlines name, most headlines first, then in the list's order. */
export function topicsOf(story: Story): Topic[] {
  const lines = storyText(story);
  return TOPICS.map((t, i) => ({ t, i, n: lines.filter((l) => t.words.test(l)).length }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map((x) => x.t);
}

function politicsPool(story: Story): Pool | null {
  const lines = storyText(story);
  if (!lines.some((l) => POLITICS.test(l))) return null;
  const region = lines.some((l) => FEDERAL.test(l)) ? "ACT" : policeOf(story) ?? (/^(politics|australia)$/.test(story.section) ? "ACT" : null);
  const house = region ? PARLIAMENT[region] : undefined;
  return house ? { ...house, looks: "a photo of a parliament building" } : null;
}

/** A place's views: its skyline and landscapes, and its own Commons category (from Wikidata). */
function placePool(e: Entity): Pool {
  const name = e.item.category ?? e.item.label;
  return { subject: e.item.label, categories: [`Skylines of ${name}`, `Landscapes of ${name}`, name], looks: `a photo of ${e.item.label}` };
}

/**
 * The pools a story tries in order: politics, its topics, the towns and cities it names, then the states and
 * countries it names, then its own state or New Zealand (by section). A crime story (owner: the place, a court or the
 * police vehicle) tries only a court among the topics: a school stabbing never shows a classroom.
 */
export function ladderPools(story: Story, entities: Entity[], crime: boolean): Pool[] {
  const places = entities.filter((e) => e.kind === "place").sort((a, b) => b.mentions - a.mentions);
  const politics = crime ? null : politicsPool(story);
  const home = policeOf(story);
  const topics = crime ? TOPICS.filter((t) => t.subject === "Courts") : topicsOf(story);
  const pools: Pool[] = [
    ...(politics ? [politics] : []),
    ...topics.map((t) => ({ subject: t.subject, categories: t.categories, looks: t.looks })),
    ...places.filter((e) => !isBroad(e)).map(placePool),
    ...places.filter((e) => isBroad(e)).map(placePool),
    ...(home && HOME[home] ? [{ ...HOME[home]!, looks: `a landscape photo of ${HOME[home]!.subject}` }] : []),
  ];
  return pools.filter((p, i) => pools.findIndex((q) => q.subject === p.subject) === i);
}

const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const TIMEOUT_MS = 20_000;
const LISTED = 500;
const POOL_SIZE = 80;
/** A category with fewer photos than this is topped up from its first subcategories. */
const ENOUGH = 30;
const SUBCATEGORIES = 8;
const WIDEST = 2.4;
const NARROWEST = 1.2;
const SHOW_WIDTH = 400;

interface Listing {
  files: string[];
  subcategories: string[];
}

/** A category's JPEG files and subcategories. Kept a week; a failure is tried next edition. */
async function listCategory(category: string, cache: ImageCache): Promise<Listing> {
  const key = `catlist1:${category}`;
  const known = cache.get<Listing>(key);
  if (known) return known;
  const params = new URLSearchParams({ action: "query", format: "json", formatversion: "2", list: "categorymembers", cmtitle: `Category:${category}`, cmtype: "file|subcat", cmlimit: String(LISTED) });
  try {
    const res = await fetch(`${COMMONS_API}?${params}`, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Commons API ${res.status}`);
    const members = ((await res.json()).query?.categorymembers ?? []) as { title: string; ns: number }[];
    const listing = {
      files: members.filter((m) => m.ns === 6 && /\.jpe?g$/i.test(m.title)).map((m) => m.title.replace(/^File:/, "")).filter((f) => !notAPhotoFile(f)),
      subcategories: members.filter((m) => m.ns === 14).map((m) => m.title.replace(/^Category:/, "")),
    };
    cache.set(key, listing);
    return listing;
  } catch (err) {
    console.log(`Commons category "${category}" not listed (${err instanceof Error ? err.message : err}).`);
    return { files: [], subcategories: [] };
  }
}

/** A pool's photos: free, landscape JPEGs from its categories (and their first subcategories when few). */
export async function poolPhotos(pool: Pool, cache: ImageCache): Promise<Photo[]> {
  const files: string[] = [];
  for (const category of pool.categories) {
    const listing = await listCategory(category, cache);
    files.push(...listing.files);
    if (listing.files.length < ENOUGH) {
      for (const sub of listing.subcategories.slice(0, SUBCATEGORIES)) files.push(...(await listCategory(sub, cache)).files);
    }
  }
  const unique = [...new Set(files)].slice(0, POOL_SIZE);
  const found = await findFiles(new Map(unique.map((f) => [f, pool.subject])), cache);
  return unique.flatMap((f) => {
    const photo = found.get(f);
    if (!photo || photo.width < SHOW_WIDTH) return [];
    const ratio = photo.width / photo.height;
    if (ratio < NARROWEST || ratio > WIDEST) return [];
    return [{ ...photo, subject: pool.subject, title: f.replace(/\.\w+$/, ""), standIn: true, related: true }];
  });
}

/**
 * The fixed pools' photos, listed and checked once (`src/tools/build-pools.ts`), so an edition asks Commons nothing
 * for them: four machines listing every category at once were refused (HTTP 429) on 21 Nov. Rebuild after changing
 * a topic's categories. A pool missing from the file is listed live.
 */
export const POOL_FILE = "config/photo-pools.json";
export const poolKey = (pool: Pool) => pool.categories.join("|");
let saved: Promise<Record<string, Photo[]>> | null = null;

function savedPools(): Promise<Record<string, Photo[]>> {
  saved ??= readFile(POOL_FILE, "utf8")
    .then((text) => (JSON.parse(text) as { pools?: Record<string, Photo[]> }).pools ?? {})
    .catch(() => ({}));
  return saved;
}

/** A pool's photos, and whether CLIP has checked them already (true for the saved pools). */
export async function poolChoices(pool: Pool, cache: ImageCache): Promise<{ photos: Photo[]; checked: boolean }> {
  const fixed = (await savedPools())[poolKey(pool)];
  if (fixed) return { photos: fixed.map((p) => ({ ...p, subject: pool.subject })), checked: true };
  return { photos: await poolPhotos(pool, cache), checked: false };
}

const NOT_IT = ["a map or a diagram", "a document or a page of text", "a close-up portrait photo of a person's face"];
const LOOKS = 0.22;

/** CLIP sees the pool's topic or place in the photo more than a portrait, a map or text. Kept a week per pool and file. */
export async function showsPool(photo: Photo, pool: Pool, cache: ImageCache): Promise<boolean> {
  const key = `poolok:${pool.looks}|${photo.src}`;
  const known = cache.get<boolean>(key);
  if (known !== undefined) return known;
  const scores = await Promise.all([pool.looks, ...NOT_IT].map((label) => photoScores(label, [photo.src])));
  if (scores.some((s) => s?.[0] == null)) return false;
  const [it, ...others] = scores.map((s) => s![0]!);
  const yes = it! >= LOOKS && others.every((o) => it! > o);
  cache.set(key, yes);
  return yes;
}
