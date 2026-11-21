import type { Story } from "../lib/stories.js";
import type { Photo } from "./wikimedia.js";

/** Every country's English name, plus short forms common in photo titles. Australia is home, so it never counts. */
const COUNTRY = (() => {
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  const found = new Set(["USA", "UK", "England", "Scotland", "Wales"]);
  for (const a of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    for (const b of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      const name = names.of(a + b);
      if (name && name !== a + b && !/[()]/.test(name)) found.add(name);
    }
  }
  found.delete("Australia");
  return new RegExp(`(?<![\\p{L}])(${[...found].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}])`, "gu");
})();

const US_STATES =
  "Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming";
const US_STATE = new RegExp(`\\b(${US_STATES})\\b|\\bU\\.S\\.`);
/** Other ways reports name a country: a story saying "US" or "Britain" is about the United States or United Kingdom. */
const ALSO_NAMED: Record<string, RegExp> = {
  "United States": new RegExp(`\\b(United States|USA|US|U\\.S\\.|America|Americans?|Trump|White House|Congress|Capitol Hill|Pentagon|Republicans?|Democrats?|GOP|bipartisan|filibuster|${US_STATES})\\b`),
  "United Kingdom": /\b(United Kingdom|UK|Britain|British|England|English|Scotland|Scottish|Wales|Welsh|London)\b/,
  "New Zealand": /\b(New Zealand|NZ|Kiwis?|Aotearoa|Auckland|Wellington|Christchurch)\b/,
  Australia: /\b(Australia|Australian?s?|Aussies?|Canberra|Sydney|Melbourne|Brisbane|Perth|Adelaide|Hobart|Darwin)\b/,
};
ALSO_NAMED.USA = ALSO_NAMED["United States"]!;
ALSO_NAMED.UK = ALSO_NAMED["United Kingdom"]!;
ALSO_NAMED.England = ALSO_NAMED["United Kingdom"]!;
ALSO_NAMED.Scotland = ALSO_NAMED["United Kingdom"]!;
ALSO_NAMED.Wales = ALSO_NAMED["United Kingdom"]!;

function storyText(story: Story): string {
  return story.items.map((i) => `${i.title} ${i.summary ?? ""}`).join(" ");
}

function mentions(text: string, country: string): boolean {
  return (ALSO_NAMED[country] ?? new RegExp(`(?<![\\p{L}])${country.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}])`, "u")).test(text);
}

/** Captions often name only the city: "Nuclear Energy Summit, Brussels Expo". */
const CITY_COUNTRY: Record<string, string> = {
  London: "United Kingdom", Manchester: "United Kingdom", Edinburgh: "United Kingdom", Glasgow: "United Kingdom", Bristol: "United Kingdom",
  Paris: "France", Berlin: "Germany", Munich: "Germany", Brussels: "Belgium", Rome: "Italy", Milan: "Italy", Madrid: "Spain",
  Barcelona: "Spain", Lisbon: "Portugal", Amsterdam: "Netherlands", Geneva: "Switzerland", Zurich: "Switzerland", Vienna: "Austria",
  Moscow: "Russia", Kyiv: "Ukraine", Istanbul: "Turkey", Ankara: "Turkey", Antalya: "Turkey", Yerevan: "Armenia", Jerusalem: "Israel",
  "Tel Aviv": "Israel", Dubai: "United Arab Emirates", Ottawa: "Canada", Toronto: "Canada", Vancouver: "Canada", Montreal: "Canada",
  "Cape Breton": "Canada", "Nova Scotia": "Canada", Halifax: "Canada",
  "New York": "United States", "Los Angeles": "United States", Chicago: "United States", "San Francisco": "United States",
  "Washington, D.C.": "United States", Tokyo: "Japan", Osaka: "Japan", Beijing: "China", Shanghai: "China", Seoul: "South Korea",
  Delhi: "India", Mumbai: "India", Jakarta: "Indonesia", Bali: "Indonesia", Bangkok: "Thailand", Manila: "Philippines",
  "Kuala Lumpur": "Malaysia", "Port Moresby": "Papua New Guinea", Suva: "Fiji",
};
const CITY = new RegExp(`\\b(${Object.keys(CITY_COUNTRY).map((c) => c.replace(/[.]/g, "\\.")).join("|")})(?![\\p{L}])`, "gu");

/** A caption showing a building or a place rather than a thing. */
const BUILT =
  /\b(building|house|court(house)?s?|parliament|capitol|hall|offices?|tower|headquarters|street|road|avenue|lane|square|skyline|city|cbd|downtown|town|suburb|station|bridge|harbou?r|port|wharf|beach|stadium|arena|ground|oval|hospital|school|university|college|campus|church|cathedral|museum|library|airport|terminal|mall|shopping cent(re|er)|plaza|palace|embassy|bank|exchange|treasury|ministry|department|hotel|casino|prison|police station|base|barracks)\b/i;

/**
 * Australian states and territories, by name and main towns. Canberra is left out: federal stories name many states
 * and Parliament House suits them all.
 */
const STATES: RegExp[] = [
  /\b(Western Australian?|WA|Perth|Fremantle|Mandurah|Bunbury|Kalgoorlie|Geraldton|Albany|Broome|Karratha|Port Hedland|Pilbara|Kimberley|Rottnest)\b/,
  /\b(South Australian?|SA|Adelaide|Mount Gambier|Whyalla|Port Augusta|Barossa)\b/,
  /\b(Northern Territory|NT|Darwin|Alice Springs|Uluru)\b/,
  /\b(Queensland(er)?s?|Qld|QLD|Brisbane|Gold Coast|Sunshine Coast|Cairns|Townsville|Toowoomba|Rockhampton)\b/,
  /\b(New South Wales|NSW|Sydney|Newcastle|Wollongong|Bondi|Parramatta|Byron Bay)\b/,
  /\b(Victorian?s?|Vic|Melbourne|Geelong|Ballarat|Bendigo)\b/,
  /\b(Tasmanian?s?|Tas|Hobart|Launceston|Beaconsfield)\b/,
];

/** A photo from one state on a story about others: a Darwin courthouse on a South Australian trial. */
function otherState(caption: string, text: string): boolean {
  const shown = STATES.filter((s) => s.test(caption));
  const named = STATES.filter((s) => s.test(text));
  return shown.length > 0 && named.length > 0 && !shown.some((s) => named.includes(s));
}

/** Roughly where a camera position is: the Australian mainland and Tasmania, New Zealand, or anywhere else. */
function regionOf(lat: number, lon: number): "Australia" | "New Zealand" | "abroad" {
  if (lat >= -44.5 && lat <= -9 && lon >= 112 && lon <= 154.5) return "Australia";
  if (lat >= -48 && lat <= -33.5 && lon >= 165.5 && lon <= 179.99) return "New Zealand";
  return "abroad";
}

/** Whether the story is about somewhere other than Australia and New Zealand. */
function aboutAbroad(story: Story, text: string): boolean {
  if (story.section === "world") return true;
  return [...text.matchAll(COUNTRY)].some((m) => m[1] !== "New Zealand") || mentions(text, "United States") || mentions(text, "United Kingdom");
}

/**
 * A photo of somewhere the story isn't about would mislead (owner, 10 Nov 2026: a US federal building on an
 * Australian story). Two tests:
 * 1. where the camera was, when the file records it: abroad is only for stories about abroad; New Zealand only for
 *    stories that mention it, and Australia, for New Zealand stories, only when they mention Australia;
 * 2. the caption: a country (or US state) the story's reports never mention. "Parliament of Victoria" finds the
 *    British Columbia Parliament Building in Victoria, Canada. Likewise an Australian state the story doesn't name
 *    when it names others (`otherState`).
 */
export function shotElsewhere(photo: Photo, story: Story, place = BUILT.test(photo.subject)): boolean {
  const text = storyText(story);
  // A building is the wrong one when the camera was somewhere else. An animal is the wrong one when the caption names a different species or a different island (checked below).
  if (place && photo.lat !== undefined && photo.lon !== undefined) {
    const region = regionOf(photo.lat, photo.lon);
    if (region === "abroad" && !aboutAbroad(story, text)) return true;
    if (region === "New Zealand" && story.section !== "new-zealand" && !mentions(text, "New Zealand")) return true;
    if (region === "Australia" && story.section === "new-zealand" && !mentions(text, "Australia")) return true;
  }
  // "New South Wales" isn't Wales.
  const caption = (photo.title ?? photo.subject).replace(/New South Wales/gi, "NSW");
  const home = story.section === "new-zealand" ? "New Zealand" : "Australia";
  const cities = [...caption.matchAll(CITY)].map((m) => m[1]!).filter((city) => !mentions(text, city));
  const countries = [...[...caption.matchAll(COUNTRY)].map((m) => m[1]!), ...cities.map((city) => CITY_COUNTRY[city]!)]
    .filter((c) => c !== home);
  if (US_STATE.test(caption)) countries.push("United States");
  // Captions name cities more often than countries: "Royal Perth Hospital" belongs on a New Zealand story only when it mentions Australia.
  if (story.section === "new-zealand" && mentions(caption, "Australia")) countries.push("Australia");
  if (story.section !== "new-zealand" && mentions(caption, "New Zealand")) countries.push("New Zealand");
  if (countries.some((c) => !mentions(text, c)) || otherState(caption, text)) return true;
  const told = [story.writeup?.summary?.headline, story.headline.title, text].filter(Boolean).join(" ");
  return wrongAnimal(caption, told) || farIsland(caption, told);
}

/**
 * A photo of one species on a story about another. An elephant seal is not Neil the seal.
 * A humpback still suits a story that says whale.
 */
const DIFFERENT_SPECIES: { photo: RegExp; story: RegExp }[] = [
  { photo: /\belephant seals?\b/i, story: /\belephant\b/i },
  { photo: /\bleopard seals?\b/i, story: /\bleopard\b/i },
  { photo: /\bfur seals?\b/i, story: /\bfur seals?\b/i },
  { photo: /\b(harbour|harbor) seals?\b/i, story: /\b(harbour|harbor) seals?\b/i },
  { photo: /\b(weddell|crabeater|bearded|harp|hooded) seals?\b/i, story: /\b(weddell|crabeater|bearded|harp|hooded)\b/i },
  { photo: /\b(great white|tiger|hammerhead|whale) sharks?\b/i, story: /\b(great white|tiger sharks?|hammerheads?|whale sharks?|sharks?)\b/i },
];

function wrongAnimal(caption: string, text: string): boolean {
  return DIFFERENT_SPECIES.some((s) => s.photo.test(caption) && !s.story.test(text));
}

/** "Kerguelen Islands" on a Tasmanian story. The name before Island(s) has to be in the story. */
function farIsland(caption: string, text: string): boolean {
  const lower = text.toLowerCase();
  for (const match of caption.matchAll(/\b(\p{Lu}[\p{L}'’.-]+)\s+Islands?\b/gu)) {
    if (!lower.includes(match[1]!.toLowerCase())) return true;
  }
  return false;
}
