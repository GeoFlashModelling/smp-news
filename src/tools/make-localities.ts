/**
 * Writes src/lib/localities.ts: Australian suburbs and towns that belong to one state, for keeping "stabbing at
 * Cannington" and "Sydney shopping centre stabbing" apart. Run by hand when the ABS releases new localities:
 *
 *   npx tsx src/tools/make-localities.ts <folder>
 *
 * The folder holds these free downloads:
 *   sal/             SAL_2021_AUST.xlsx unzipped (ABS ASGS Edition 3 allocation file, CC BY 4.0)
 *   en-AU.dic        https://github.com/wooorm/dictionaries dictionaries/en-AU/index.dic (Hunspell)
 *   Names_2010Census.csv   US Census 2010 surnames (public domain)
 *   dist.male.first, dist.female.first   US Census 1990 first names (public domain)
 *   cities15000.txt  GeoNames cities over 15,000 people (CC BY 4.0)
 *   admin1CodesASCII.txt, admin2Codes.txt, countryInfo.txt   GeoNames states, counties and countries (CC BY 4.0)
 *
 * A name is left out when another state has a place of that name of similar size, when it is an English word
 * ("Bluff"), or a city overseas ("Dublin"). A well-known name ("Logan") or a common surname or first name ("Curtin")
 * counts only after "in", "at", "near" or "from". Names made only of English words
 * ("Mill Park", "Sandy Bay") count only in sentence-case headlines, where they are capitalised because they are names.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) throw new Error("Usage: make-localities.ts <folder with the downloads>");

const STATES: Record<string, string> = { "1": "NSW", "2": "VIC", "3": "QLD", "4": "SA", "5": "WA", "6": "TAS", "7": "NT", "8": "ACT" };
/** Surnames and first names more common than this are left out. */
const COMMON_SURNAMES = 5000;
/** Bassendean in Perth against a hamlet in NSW: a name shared with much smaller places still belongs to one state. */
const DOMINANT = 5;
/** Overseas cities this size or bigger take the name ("Dublin"); smaller ones don't ("Penrith" in England). */
const OVERSEAS_CITY = 100000;

const read = (file: string) => readFileSync(join(dir, file), "utf8");
const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");

/** Each name's mesh blocks (the ABS's smallest areas) by state: a rough size. */
function localities(): Map<string, Map<string, number>> {
  const shared = [...read("sal/xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    decode([...m[1]!.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")),
  );
  const byName = new Map<string, Map<string, number>>();
  let columns: Record<string, string> | null = null;
  for (const row of read("sal/xl/worksheets/sheet1.xml").matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: Record<string, string> = {};
    for (const c of row[1]!.matchAll(/<c r="([A-Z]+)\d+"([^>]*)>(?:<v>([\s\S]*?)<\/v>)?/g)) {
      cells[c[1]!] = /t="s"/.test(c[2]!) ? shared[Number(c[3])]! : (c[3] ?? "");
    }
    if (!columns) {
      if (Object.values(cells).includes("SAL_NAME_2021")) columns = Object.fromEntries(Object.entries(cells).map(([k, v]) => [v, k]));
      continue;
    }
    const code = cells[columns.SAL_CODE_2021!];
    const state = code && STATES[code[0]!];
    if (!state) continue;
    const name = cells[columns.SAL_NAME_2021!]!.replace(/\s*\([^)]*\)\s*$/, "").trim();
    const states = byName.get(name) ?? new Map<string, number>();
    states.set(state, (states.get(state) ?? 0) + 1);
    byName.set(name, states);
  }
  return byName;
}

/** The state whose place of this name is at least `DOMINANT` times the size of all others together. */
function stateOf(states: Map<string, number>): string | null {
  const [top, ...rest] = [...states].sort((a, b) => b[1] - a[1]);
  const others = rest.reduce((sum, [, blocks]) => sum + blocks, 0);
  return top && top[1] >= DOMINANT * others ? top[0] : null;
}

const words = new Set<string>();
const proper = new Set<string>();
for (const line of read("en-AU.dic").split(/\r?\n/).slice(1)) {
  const word = line.split("/")[0]!.trim();
  (/^\p{Lu}/u.test(word) ? proper : words).add(word.toLowerCase());
}
const anyName = new Set<string>();
const people = new Set<string>();
for (const line of read("Names_2010Census.csv").split(/\r?\n/).slice(1)) {
  const [name, rank] = line.split(",");
  if (!name) continue;
  anyName.add(name.toLowerCase());
  if (Number(rank) <= COMMON_SURNAMES) people.add(name.toLowerCase());
}
for (const file of ["dist.male.first", "dist.female.first"]) {
  for (const line of read(file).split(/\r?\n/)) people.add(line.split(/\s+/)[0]!.toLowerCase());
}
// The dictionary's proper nouns that are also people's names: "Kelly", "Logan", but not "Mildura".
for (const word of proper) if (anyName.has(word)) people.add(word);
const overseas = new Set<string>();
/** The biggest overseas city of each name: "in Logan" is Logan City (345,000), not Logan, Utah (50,000). */
const overseasCity = new Map<string, number>();
/** Overseas countries and states: "in Denmark" or "in Montana" is never the Australian town. */
const overseasRegion = new Set<string>();
/** Overseas counties: "in Hampshire" isn't the Tasmanian town, but a big city such as Logan beats Logan County, Kansas. */
const overseasCounty = new Set<string>();
for (const line of read("cities15000.txt").split(/\r?\n/)) {
  const f = line.split("\t");
  if (!f[8] || f[8] === "AU") continue;
  const people = Number(f[14]);
  for (const n of [f[1], f[2]]) if (n) overseasCity.set(n.toLowerCase(), Math.max(people, overseasCity.get(n.toLowerCase()) ?? 0));
  if (people >= OVERSEAS_CITY) for (const n of [f[1], f[2]]) if (n) overseas.add(n.toLowerCase());
}
for (const [file, into] of [["admin1CodesASCII.txt", overseasRegion], ["admin2Codes.txt", overseasCounty]] as const) {
  for (const line of read(file).split(/\r?\n/)) {
    const [code, name, ascii] = line.split("\t");
    if (code && !code.startsWith("AU.")) for (const n of [name, ascii]) if (n) into.add(n.toLowerCase().replace(/^(county|city) of /, "").replace(/ (county|shire|district)$/, ""));
  }
}
for (const line of read("countryInfo.txt").split(/\r?\n/)) {
  if (!line || line.startsWith("#")) continue;
  for (const part of line.split("\t")[4]!.toLowerCase().split(/ and |, /)) overseasRegion.add(part.trim());
}

// Cities the ABS file has only as suburbs ("Logan Central", not "Logan"): GeoNames' Australian cities, "Logan City" as "Logan".
const GEONAMES_STATES: Record<string, string> = { "01": "ACT", "02": "NSW", "03": "NT", "04": "QLD", "05": "SA", "06": "TAS", "07": "VIC", "08": "WA" };
const places = localities();
/** Federal stories name Canberra whatever state they are about. */
const NOT_A_STATE = new Set(["Canberra"]);
const australianCity = new Map<string, number>();
for (const line of read("cities15000.txt").split(/\r?\n/)) {
  const f = line.split("\t");
  const state = f[8] === "AU" && GEONAMES_STATES[f[10] ?? ""];
  const name = f[1]?.replace(/ City$/, "");
  if (!state || !name || NOT_A_STATE.has(name)) continue;
  australianCity.set(name.toLowerCase(), Number(f[14]));
  // About 100 people to a mesh block, so Logan City (Queensland) outweighs the hamlet of Logan in Victoria.
  const states = places.get(name) ?? new Map<string, number>();
  states.set(state, Math.max(states.get(state) ?? 0, Math.round(Number(f[14]) / 100)));
  places.set(name, states);
}

const plain: Record<string, string[]> = {};
const sentence: Record<string, string[]> = {};
const inContext: Record<string, string[]> = {};
let kept = 0;
for (const [name, states] of places) {
  const state = stateOf(states);
  if (!state || !/^\p{Lu}/u.test(name)) continue;
  const key = name.toLowerCase();
  const parts = key.split(/[\s-]+/);
  if (overseas.has(key)) continue;
  if (parts.length === 1 && (words.has(key) || key.length < 4)) continue;
  if (parts.length === 1 && people.has(key)) {
    const size = australianCity.get(key) ?? 1;
    if (overseasRegion.has(key) || (overseasCounty.has(key) && size < OVERSEAS_CITY) || (overseasCity.get(key) ?? 0) >= size) continue;
    (inContext[state] ??= []).push(name);
    kept++;
    continue;
  }
  const list = parts.every((p) => words.has(p) || people.has(p)) ? sentence : plain;
  (list[state] ??= []).push(name);
  kept++;
}
const out = (lists: Record<string, string[]>) =>
  Object.entries(lists)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([state, names]) => `  ${state}: ${JSON.stringify(names.sort().join("|"))},`)
    .join("\n");
writeFileSync(
  join(import.meta.dirname, "../lib/localities.ts"),
  `// Generated by src/tools/make-localities.ts from the ABS Suburbs and Localities 2021 (CC BY 4.0). Do not edit.\n\n` +
    `/** Suburbs and towns that belong to one state, by state. */\nexport const LOCALITIES: Record<string, string> = {\n${out(plain)}\n};\n\n` +
    `/** Ones made only of everyday words ("Mill Park"), trusted only in sentence-case headlines. */\nexport const LOCALITIES_IN_SENTENCES: Record<string, string> = {\n${out(sentence)}\n};\n\n` +
    `/** Ones that are also people's names ("Logan"), trusted only after "in", "at", "near" or "from". */\nexport const LOCALITIES_IN_CONTEXT: Record<string, string> = {\n${out(inContext)}\n};\n`,
);
console.log(`${kept} localities written`);
