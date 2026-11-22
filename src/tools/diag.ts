/**
 * Small look-ups for diagnosing a live edition's grouping, sections and pictures. Run from `app/`.
 *
 *   npm run diag -- story <run> <regex>            stories with a report whose headline matches, with every report
 *   npm run diag -- why <run> <regex>…             front-page stories whose headline matches: flags, topics, ladder pools
 *   npm run diag -- regroup <run> [regex]          group the edition's reports with this computer's code; stories that
 *                                                  differ from the published edition (or, with a regex, matching groups)
 *   npm run diag -- split <run>                    identical headlines that ended up in more than one published story
 *   npm run diag -- boilerplate <run> [source]     what stripBoilerplate cuts, per outlet (with a source id: examples)
 *   npm run diag -- pair "<a>" "<b>" …             embedding similarity of each pair of headlines
 *   npm run diag -- pool <regex>                   files in the saved pools whose key matches
 *   npm run diag -- unfit                          saved-pool files the title filters drop
 *   npm run diag -- pool-use <run>                 how many of each saved pool's files are held or shown once
 *   npm run diag -- held-stale <run>               held related photos their saved pool no longer offers, and held
 *                                                  police vehicles a fresh pick would not reach
 *   npm run diag -- dump-sections <run> <out.json> every story's section, keyed by its reports, with this computer's code
 *   npm run diag -- dump-flags <run> <out.json>    every story's section, legal and crime flags, police force, topics
 *   npm run diag -- dump-ladder <run> <out.json> [all]  each front-page (or every) story's ladder pools (slow the
 *                                                  first time: names are looked up on Wikidata, then cached)
 *   npm run diag -- diff <before.json> <after.json>     what changed between two dumps
 *
 * <run> is an Edition workflow run id. Its files are downloaded once into .cache/picture-check/<run> (GitHub keeps
 * them for a day), the same folder `npm run picture-check` uses.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isLegalRisk } from "../ai/legal-risk.js";
import { summarisable } from "../ai/summarise.js";
import { loadSources } from "../config/sources.js";
import { ImageCache } from "../images/cache.js";
import { fixedPools, ladderPools, poolChoices, poolKey, shotAtEvent, stillInPool, topicsOf, unfitTitle, POOL_FILE, type Pool } from "../images/ladder.js";
import { fileKey, openLibrary, type Holding, type PhotoLibrary } from "../images/library.js";
import { deathRoute, policeOutgrown } from "../images/select.js";
import { isCrimeStory, isPoliceStandIn, policeOf } from "../images/standin.js";
import { storyEntities } from "../images/wikidata.js";
import type { Photo } from "../images/wikimedia.js";
import { embedAllowed } from "../lib/embed.js";
import { groupReports } from "../lib/embed-merge.js";
import { readHandoff, rebuildStories } from "../lib/handoff.js";
import { stripBoilerplate, type Item } from "../lib/normalise.js";
import { buildStories, frontStories, type Story } from "../lib/stories.js";

const [command, ...args] = process.argv.slice(2);
const CACHE_FILE = ".cache/diag-image-cache.json";

const headOf = (s: Story) => s.writeup?.summary?.headline ?? s.headline.title;
const signature = (s: Story) => s.items.map((i) => i.key).sort().join("|");
const line = (s: Story) => `[${s.items.length}] ${s.items.map((i) => `${i.source.id}: ${i.title.slice(0, 60)}`).join("  ||  ")}`.slice(0, 700);

function need(value: string | undefined, usage: string): string {
  if (!value) throw new Error(`Usage: npm run diag -- ${usage}`);
  return value;
}

async function runFolder(run: string): Promise<string> {
  const folder = resolve(".cache/picture-check", run);
  if (!existsSync(join(folder, "handoff", "edition.json.gz"))) {
    await mkdir(folder, { recursive: true });
    console.log(`Downloading edition run ${run}…`);
    execFileSync("gh", ["run", "download", run, "-D", folder, "-n", "handoff", "-p", "pictures-*"], { stdio: "inherit" });
  }
  return folder;
}

async function edition(run: string) {
  const config = await loadSources();
  const handoff = await readHandoff(join(await runFolder(run), "handoff", "edition.json.gz"));
  return rebuildStories(handoff, new Map(config.sources.map((s) => [s.id, s])));
}

async function regrouped(items: Item[], now: Date): Promise<Story[]> {
  return buildStories((await groupReports(items)).clusters, now);
}

const front = (stories: Story[], now: Date) => frontStories(stories, now, (s) => summarisable(s) !== null);

async function story(run: string, pattern: string) {
  const re = new RegExp(pattern, "i");
  for (const s of (await edition(run)).stories) {
    if (!s.items.some((i) => re.test(i.title))) continue;
    console.log(`\n[${s.section}] ${headOf(s)}  (${s.items.length})  ${s.id}`);
    for (const i of s.items) console.log(`  ${i.source.id} | ${i.title}\n      ${i.summary.slice(0, 160)}`);
  }
}

async function why(run: string, patterns: string[]) {
  const res = patterns.map((p) => new RegExp(p, "i"));
  const { now, stories } = await edition(run);
  const cache = await ImageCache.open(CACHE_FILE, now);
  for (const s of front(stories, now)) {
    if (!res.some((re) => re.test(headOf(s)))) continue;
    const legal = isLegalRisk(s.items);
    const crime = isCrimeStory(s, legal);
    console.log(`\n${headOf(s)}  ${s.id}`);
    console.log(`  section ${s.section} | legal ${legal} | crime ${crime} | police ${policeOf(s)} | topics ${topicsOf(s).map((t) => t.subject).join(", ")}`);
    for (const i of s.items) console.log(`   - ${i.source.id} | ${i.title}`);
    for (const pool of ladderPools(s, await storyEntities(s, cache), crime)) {
      const choices = await poolChoices(pool, cache);
      console.log(`   pool ${pool.subject}: ${choices.photos.length} photos (${choices.checked ? "saved" : "live"})`);
    }
  }
  await cache.save();
}

async function regroup(run: string, pattern?: string) {
  const { now, items, stories } = await edition(run);
  const local = await regrouped(items, now);
  if (pattern) {
    const re = new RegExp(pattern, "i");
    for (const s of local.filter((s) => s.items.some((i) => re.test(i.title)))) {
      console.log(`\n[${s.section}] (${s.items.length})`);
      for (const i of s.items) console.log(`  ${i.source.id} | ${i.published.toISOString()} | ${i.title}`);
    }
    return;
  }
  const multi = (list: Story[]) => list.filter((s) => s.items.length >= 2);
  const was = new Set(stories.map(signature));
  const mine = new Set(local.map(signature));
  const gone = multi(stories).filter((s) => !mine.has(signature(s)));
  const added = multi(local).filter((s) => !was.has(signature(s)));
  console.log(`multi-outlet stories: published ${multi(stories).length}, this code ${multi(local).length}; changed ${gone.length} / ${added.length}`);
  for (const s of gone) console.log(`  PUBLISHED  ${line(s)}`);
  for (const s of added) console.log(`  THIS CODE  ${line(s)}`);
}

async function split(run: string) {
  const { stories } = await edition(run);
  const byTitle = new Map<string, Set<string>>();
  for (const s of stories) {
    for (const i of s.items) {
      const t = i.title.trim().toLowerCase();
      byTitle.set(t, (byTitle.get(t) ?? new Set()).add(s.id));
    }
  }
  const apart = [...byTitle].filter(([, ids]) => ids.size > 1);
  console.log(`identical headlines in more than one story: ${apart.length}`);
  for (const [t, ids] of apart.slice(0, 40)) console.log(`  ${ids.size} | ${t}`);
}

async function boilerplate(run: string, source?: string) {
  const { items } = await edition(run);
  const before = new Map(items.map((i) => [i.key, i.summary]));
  stripBoilerplate(items);
  const cutBy = new Map<string, number>();
  for (const i of items) if (before.get(i.key) !== i.summary) cutBy.set(i.source.id, (cutBy.get(i.source.id) ?? 0) + 1);
  console.log("cut per outlet:", JSON.stringify([...cutBy].sort((a, b) => b[1] - a[1])));
  if (!source) return;
  for (const i of items.filter((i) => i.source.id === source && before.get(i.key) !== i.summary).slice(0, 6)) {
    const old = before.get(i.key)!;
    const kept = i.summary.length;
    console.log(`  kept ${kept}/${old.length}: …${old.slice(Math.max(0, kept - 60), kept)} ✂ ${old.slice(kept, kept + 160)}`);
  }
}

async function pair(titles: string[]) {
  if (titles.length < 2 || titles.length % 2) throw new Error('Usage: npm run diag -- pair "<a>" "<b>" [more pairs]');
  const vecs = await embedAllowed(titles);
  if (!vecs) throw new Error("The embedding model is not available here.");
  const cos = (x: Float32Array, y: Float32Array) => x.reduce((sum, v, k) => sum + v * y[k]!, 0);
  for (let i = 0; i < titles.length; i += 2) {
    const a = vecs[i], b = vecs[i + 1];
    console.log(`${a && b ? cos(a, b).toFixed(2) : "n/a "}  ${titles[i]} || ${titles[i + 1]}`);
  }
}

async function savedPools(): Promise<Record<string, Photo[]>> {
  return (JSON.parse(await readFile(POOL_FILE, "utf8")) as { pools: Record<string, Photo[]> }).pools;
}

async function pool(pattern: string) {
  const re = new RegExp(pattern, "i");
  for (const [key, photos] of Object.entries(await savedPools())) {
    if (!re.test(key)) continue;
    console.log(`${key}  (${photos.length})`);
    for (const p of photos) console.log(`  ${decodeURIComponent(p.page.split("/").pop() ?? p.src)}  ${p.originalWidth}x${p.originalHeight}`);
  }
}

async function unfit() {
  let total = 0, event = 0, dropped = 0;
  for (const [key, photos] of Object.entries(await savedPools())) {
    const pool: Pool = { subject: key, looks: "", categories: key.split("|") };
    for (const p of photos) {
      total++;
      const title = p.title ?? "";
      if (shotAtEvent(title, pool)) event++;
      if (unfitTitle(title, pool)) {
        dropped++;
        console.log(`${key.slice(0, 35)} | ${title}`);
      }
    }
  }
  console.log({ total, eventOnly: event, unfit: dropped });
}

async function heldStale(run: string) {
  const folder = await runFolder(run);
  const bySubject = new Map(fixedPools().map((p) => [p.subject, p]));
  const holding = new Map<string, Holding>();
  for (const top of await readdir(folder, { withFileTypes: true })) {
    if (!top.isDirectory() || !top.name.startsWith("pictures")) continue;
    for (const shard of await readdir(join(folder, top.name), { withFileTypes: true })) {
      if (!shard.isDirectory() || !shard.name.startsWith("shard-")) continue;
      const lib = await openLibrary(join(folder, top.name, shard.name, "photo-library.json"));
      for (const [id, held] of Object.entries(lib.holding)) if (held.photo.related || isPoliceStandIn(held.photo)) holding.set(id, held);
    }
  }
  const { stories } = await edition(run);
  let police = 0, outgrown = 0;
  for (const s of stories) {
    const held = holding.get(s.id);
    if (!held || !isPoliceStandIn(held.photo)) continue;
    holding.delete(s.id);
    police++;
    if (!policeOutgrown(s, held.photo, isLegalRisk(s.items))) continue;
    outgrown++;
    console.log(`${s.id}  ${held.subject.padEnd(26)} ${headOf(s).slice(0, 80)}`);
  }
  console.log(`held police vehicles ${police}, a fresh pick would not reach ${outgrown}`);
  for (const [id, held] of holding) if (!held.photo.related) holding.delete(id);
  let stale = 0, unknown = 0;
  for (const [id, held] of holding) {
    const p = bySubject.get(held.subject);
    if (!p) { unknown++; continue; }
    if ((await stillInPool(p, (src) => fileKey(src) === fileKey(held.photo.src))) === false) {
      stale++;
      console.log(`${id}  ${held.subject.padEnd(26)} ${decodeURIComponent(held.photo.src.split("/").pop()?.split("?")[0] ?? "").slice(0, 80)}`);
    }
  }
  const related = holding.size;
  console.log(`held related ${related}, no longer in their pool ${stale}, pool not a fixed topic ${unknown}`);
}

async function poolUse(run: string) {
  const folder = await runFolder(run);
  const saved = await savedPools();
  const libs: PhotoLibrary[] = [];
  for (const top of await readdir(folder, { withFileTypes: true })) {
    if (!top.isDirectory() || !top.name.startsWith("pictures")) continue;
    for (const shard of await readdir(join(folder, top.name), { withFileTypes: true })) {
      if (shard.isDirectory() && shard.name.startsWith("shard-")) libs.push(await openLibrary(join(folder, top.name, shard.name, "photo-library.json")));
    }
  }
  const rows = fixedPools().flatMap((p) => {
    const files = new Set((saved[poolKey(p)] ?? []).map((photo) => fileKey(photo.src)));
    if (!files.size) return [];
    const taken = new Set<string>();
    for (const lib of libs) {
      for (const held of Object.values(lib.holding)) if (held.subject === p.subject && files.has(fileKey(held.photo.src))) taken.add(fileKey(held.photo.src));
      for (const file of lib.once[p.subject.toLowerCase()] ?? []) if (files.has(fileKey(file))) taken.add(fileKey(file));
    }
    return [{ subject: p.subject, size: files.size, taken: taken.size }];
  });
  rows.sort((a, b) => b.taken / b.size - a.taken / a.size);
  console.log("taken / size  pool  (held by a story or shown once; a full pool gives later stories nothing)");
  for (const r of rows.filter((r) => r.taken)) console.log(`${String(r.taken).padStart(5)} / ${String(r.size).padEnd(4)} ${r.subject}`);
}

async function dumpSections(run: string, out: string) {
  const { now, items } = await edition(run);
  const stories = await regrouped(items, now);
  const rows = Object.fromEntries(stories.map((s) => [signature(s), { section: s.section, title: s.headline.title, n: s.items.length }]));
  await writeFile(out, JSON.stringify(rows));
  console.log(`${stories.length} stories written to ${out}`);
}

async function dumpLadder(run: string, out: string, all: boolean) {
  const { now, stories } = await edition(run);
  const cache = await ImageCache.open(CACHE_FILE, now);
  const rows: Record<string, { head: string; pools: string[] }> = {};
  for (const s of all ? stories : front(stories, now)) {
    const pools = ladderPools(s, await storyEntities(s, cache), isCrimeStory(s, isLegalRisk(s.items)));
    rows[s.id] = { head: headOf(s), pools: pools.map((p) => p.subject) };
  }
  await writeFile(out, JSON.stringify(rows));
  await cache.save();
  console.log(`${Object.keys(rows).length} stories written to ${out}`);
}

async function dumpFlags(run: string, out: string) {
  const { stories } = await edition(run);
  const rows: Record<string, { head: string; section: string; legal: boolean; crime: boolean; death: string; police: string | null; topics: string[] }> = {};
  for (const s of stories) {
    const legal = isLegalRisk(s.items);
    rows[s.id] = { head: headOf(s), section: s.section, legal, crime: isCrimeStory(s, legal), death: deathRoute(s), police: policeOf(s), topics: topicsOf(s).map((t) => t.subject) };
  }
  await writeFile(out, JSON.stringify(rows));
  console.log(`${stories.length} stories written to ${out}`);
}

async function diff(beforeFile: string, afterFile: string) {
  const [before, after] = await Promise.all([beforeFile, afterFile].map(async (f) => JSON.parse(await readFile(f, "utf8")) as Record<string, unknown>));
  const show = (v: unknown) => {
    const pools = (v as { pools?: unknown } | undefined)?.pools;
    return Array.isArray(pools) ? pools.join(" > ") : JSON.stringify(v);
  };
  let changed = 0;
  for (const key of Object.keys(after!)) {
    const a = show(before![key]), b = show(after![key]);
    if (a === b) continue;
    changed++;
    const head = (after![key] as { head?: string; title?: string }).head ?? (after![key] as { title?: string }).title ?? key;
    console.log(`${head}\n   was: ${a}\n   now: ${b}`);
  }
  console.log(`changed ${changed} of ${Object.keys(after!).length}`);
}

const commands: Record<string, () => Promise<void>> = {
  story: () => story(need(args[0], "story <run> <regex>"), need(args[1], "story <run> <regex>")),
  why: () => why(need(args[0], "why <run> <regex>…"), args.slice(1).length ? args.slice(1) : ["."]),
  regroup: () => regroup(need(args[0], "regroup <run> [regex]"), args[1]),
  split: () => split(need(args[0], "split <run>")),
  boilerplate: () => boilerplate(need(args[0], "boilerplate <run> [source]"), args[1]),
  pair: () => pair(args),
  pool: () => pool(need(args[0], "pool <regex>")),
  unfit: () => unfit(),
  "pool-use": () => poolUse(need(args[0], "pool-use <run>")),
  "held-stale": () => heldStale(need(args[0], "held-stale <run>")),
  "dump-sections": () => dumpSections(need(args[0], "dump-sections <run> <out.json>"), need(args[1], "dump-sections <run> <out.json>")),
  "dump-flags": () => dumpFlags(need(args[0], "dump-flags <run> <out.json>"), need(args[1], "dump-flags <run> <out.json>")),
  "dump-ladder": () => dumpLadder(need(args[0], "dump-ladder <run> <out.json> [all]"), need(args[1], "dump-ladder <run> <out.json> [all]"), args[2] === "all"),
  diff: () => diff(need(args[0], "diff <before.json> <after.json>"), need(args[1], "diff <before.json> <after.json>")),
};

const run = command ? commands[command] : undefined;
if (!run) {
  console.log(`Commands: ${Object.keys(commands).join(", ")}. See the top of src/tools/diag.ts.`);
  process.exitCode = command ? 1 : 0;
} else {
  await run();
}
