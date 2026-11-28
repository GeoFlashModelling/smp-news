/**
 * Builds the related-photo pools once (`src/images/ladder.ts`): lists each topic, parliament and home-state pool's
 * Commons categories, keeps the free landscape photos CLIP sees as the pool's subject and the picture model passes on
 * looking at them (`showsPoolSubject`), and saves them to config/photo-pools.json, which the editions read instead of
 * asking Commons. Also writes .cache/photo-pools.html, a page with every pool's photos for the owner to review.
 *
 *   npm run build-pools                   every pool (needs Ollama running with the picture model)
 *   npm run build-pools -- Cricket        only the pools whose subject is given (others are kept as they are)
 *   npm run build-pools -- --add "Gaza Strip" "File name.jpg"…     add photos by hand (only free files), no rebuild
 *   npm run build-pools -- --remove "Gaza Strip" "File name.jpg"…  remove photos by hand
 *   npm run build-pools -- --look [subj]  only check the saved pools' photos again, without listing Commons: drops
 *                                         those the picture model or the title filters refuse (about 2 s a photo)
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fixedPools, POOL_FILE, poolKey, poolPhotos, showsPool, unfitTitle, type Pool } from "../images/ladder.js";
import { ImageCache } from "../images/cache.js";
import { clipStats } from "../images/clip.js";
import { showsPoolSubject } from "../images/ollama.js";
import { findFiles, type Photo } from "../images/wikimedia.js";
import { fileKey } from "../images/library.js";

/** A busy topic's stories each hold a file while they run: 26 data-centre photos ran out on 22 Nov 2026. */
const KEEP = 60;
/** Files listed per pool before CLIP looks: about half are kept (Video games, with many small categories, a third). */
const LISTED = 240;
const BATCH = 8;
const CACHE_FILE = ".cache/build-pools-cache.json";
const GALLERY = ".cache/photo-pools.html";

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

let unanswered = 0;
/** Warships are the Defence pool's subject, and the vision model refuses them as weapons (28 Nov 2026: 13 of 23). */
const MILITARY_POOL = /defen[cs]e|military|navy|army/i;

/** The picture model's verdict, kept in the build cache; a photo it could not answer for is kept. */
async function looksFit(pool: Pool, photo: Photo, cache: ImageCache): Promise<boolean> {
  if (MILITARY_POOL.test(`${pool.subject} ${pool.looks}`)) return true;
  const key = `poollook3:${pool.subject}${pool.modern ? "|modern" : ""}|${photo.src}`;
  const known = cache.get<boolean>(key);
  if (known !== undefined) return known;
  const verdict = await showsPoolSubject(pool.subject, photo, pool.modern);
  if (verdict === null) {
    unanswered++;
    return true;
  }
  cache.set(key, verdict);
  return verdict;
}

/**
 * Owner, 28 Nov 2026: a review adds or removes a couple of photos by hand rather than rebuilding a pool. A file is
 * added only when Commons lists it as free; nothing else is checked, as the owner has looked at it.
 */
async function addOrRemove(mode: string, subject: string | undefined, files: string[], all: Pool[], pools: Record<string, Photo[]>, cache: ImageCache): Promise<void> {
  const pool = all.find((p) => p.subject === subject);
  if (!pool || !files.length) throw new Error(`Usage: npm run build-pools -- ${mode} "<pool subject>" "<Commons file name>"…  (subjects: ${all.map((p) => p.subject).join(", ")})`);
  const key = poolKey(pool);
  const names = files.map((f) => f.replace(/^File:/, "").replace(/_/g, " ").trim());
  const before = pools[key] ?? [];
  if (mode === "--remove") {
    const gone = new Set(names.map((n) => n.replace(/\.\w+$/, "")));
    pools[key] = before.filter((p) => !gone.has(p.title ?? ""));
    console.log(`${pool.subject}: removed ${before.length - pools[key]!.length}, ${pools[key]!.length} left.`);
    return;
  }
  const found = await findFiles(new Map(names.map((n) => [n, pool.subject])), cache);
  const added: Photo[] = [];
  for (const name of names) {
    const photo = found.get(name);
    if (!photo) {
      console.log(`Not added (not found, or not free to use): ${name}`);
      continue;
    }
    if (before.some((p) => fileKey(p.src) === fileKey(photo.src))) continue;
    added.push({ ...photo, subject: pool.subject, title: name.replace(/\.\w+$/, ""), standIn: true, related: true });
  }
  pools[key] = [...before, ...added];
  await cache.save();
  console.log(`${pool.subject}: added ${added.length}, ${pools[key]!.length} in all.`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const lookOnly = args.includes("--look");
  const only = new Set(args.filter((a) => a !== "--look"));
  const cache = await ImageCache.open(CACHE_FILE, new Date());
  let pools: Record<string, Photo[]> = {};
  try {
    pools = (JSON.parse(await readFile(POOL_FILE, "utf8")) as { pools: Record<string, Photo[]> }).pools;
  } catch {
    // first build
  }
  const all = fixedPools();
  const save = () => writeFile(POOL_FILE, JSON.stringify({ built: new Date().toISOString(), pools }, null, 1) + "\n");
  if (args[0] === "--add" || args[0] === "--remove") {
    await addOrRemove(args[0], args[1], args.slice(2), all, pools, cache);
    await save();
    return;
  }
  for (const pool of all) {
    const key = poolKey(pool);
    if (only.size && !only.has(pool.subject)) continue;
    if (lookOnly) {
      const before = pools[key] ?? [];
      const kept: Photo[] = [];
      for (const photo of before) if (!unfitTitle(photo.title ?? "", pool) && (await looksFit(pool, photo, cache))) kept.push(photo);
      pools[key] = kept;
      console.log(`${String(kept.length).padStart(3)} of ${String(before.length).padStart(2)}  ${pool.subject}`);
      await cache.save();
      await save();
      continue;
    }
    const photos = await poolPhotos(pool, cache, LISTED);
    const kept: Photo[] = [];
    const failedBefore = Object.values(clipStats.failed).reduce((a, b) => a + b, 0);
    for (let i = 0; i < photos.length && kept.length < KEEP; i += BATCH) {
      const batch = photos.slice(i, i + BATCH);
      const shows = await Promise.all(batch.map((photo) => showsPool(photo, pool, cache)));
      for (const [j, photo] of batch.entries()) if (shows[j] && kept.length < KEEP && (await looksFit(pool, photo, cache))) kept.push(photo);
    }
    pools[key] = kept;
    const failed = Object.values(clipStats.failed).reduce((a, b) => a + b, 0) - failedBefore;
    console.log(`${String(pools[key]!.length).padStart(3)} of ${String(photos.length).padStart(2)}  ${pool.subject}${failed ? `  (${failed} could not be fetched)` : ""}`);
    await cache.save();
  }
  const live = new Set(all.map(poolKey));
  for (const key of Object.keys(pools)) if (!live.has(key)) delete pools[key];
  await save();
  if (unanswered) console.log(`The picture model did not answer for ${unanswered} photos; they were kept. Is Ollama running?`);

  const sections = all.map((pool) => {
    const photos = pools[poolKey(pool)] ?? [];
    const imgs = photos.map((p) => `<a href="${escape(p.page)}" title="${escape(p.title ?? "")}"><img src="${escape(p.src)}" loading="lazy" alt=""></a>`).join("");
    return `<h2>${escape(pool.subject)} <small>${photos.length} photos · ${escape(pool.categories.join(", "))}</small></h2><div class="grid">${imgs || "<p>No photos.</p>"}</div>`;
  });
  await mkdir(".cache", { recursive: true });
  await writeFile(GALLERY, `<!doctype html><meta charset="utf-8"><title>Related-photo pools</title><style>body{font:14px system-ui;margin:20px}h2{margin:28px 0 8px}small{color:#666;font-weight:400}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:6px}img{width:100%;aspect-ratio:16/9;object-fit:cover}</style><h1>Related-photo pools</h1>${sections.join("")}`);
  console.log(`Saved ${POOL_FILE}; gallery at ${GALLERY}.`);
}

await main();
