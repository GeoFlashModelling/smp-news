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
 *
 * A name is left out when another state has a place of that name of similar size, when it is an English word
 * ("Bluff"), a well-known name ("Kelly", "Logan"), a common surname or first name ("Curtin"), or a city overseas
 * ("Dublin"). Names made only of English words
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
for (const line of read("cities15000.txt").split(/\r?\n/)) {
  const f = line.split("\t");
  if (f[8] && f[8] !== "AU" && Number(f[14]) >= OVERSEAS_CITY) for (const n of [f[1], f[2]]) if (n) overseas.add(n.toLowerCase());
}

const plain: Record<string, string[]> = {};
const sentence: Record<string, string[]> = {};
let kept = 0;
for (const [name, states] of localities()) {
  const state = stateOf(states);
  if (!state || !/^\p{Lu}/u.test(name)) continue;
  const key = name.toLowerCase();
  const parts = key.split(/[\s-]+/);
  if (overseas.has(key) || (parts.length === 1 && (words.has(key) || people.has(key) || key.length < 4))) continue;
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
    `/** Ones made only of everyday words ("Mill Park"), trusted only in sentence-case headlines. */\nexport const LOCALITIES_IN_SENTENCES: Record<string, string> = {\n${out(sentence)}\n};\n`,
);
console.log(`${kept} localities written`);
