/**
 * Builds the related-photo pools once (`src/images/ladder.ts`): lists each topic, parliament and home-state pool's
 * Commons categories, keeps the free landscape photos CLIP sees as the pool's subject, and saves them to
 * config/photo-pools.json, which the editions read instead of asking Commons. Also writes
 * .cache/photo-pools.html, a page with every pool's photos for the owner to review.
 *
 *   npm run build-pools               every pool
 *   npm run build-pools -- Cricket    only the pools whose subject is given (others are kept as they are)
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fixedPools, POOL_FILE, poolKey, poolPhotos, showsPool } from "../images/ladder.js";
import { ImageCache } from "../images/cache.js";
import { clipStats } from "../images/clip.js";
import type { Photo } from "../images/wikimedia.js";

/** A busy topic's stories each hold a file while they run: 26 data-centre photos ran out on 22 Nov 2026. */
const KEEP = 60;
/** Files listed per pool before CLIP looks: about half are kept. */
const LISTED = 160;
const BATCH = 8;
const CACHE_FILE = ".cache/build-pools-cache.json";
const GALLERY = ".cache/photo-pools.html";

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

async function main(): Promise<void> {
  const only = new Set(process.argv.slice(2));
  const cache = await ImageCache.open(CACHE_FILE, new Date());
  let pools: Record<string, Photo[]> = {};
  try {
    pools = (JSON.parse(await readFile(POOL_FILE, "utf8")) as { pools: Record<string, Photo[]> }).pools;
  } catch {
    // first build
  }
  const all = fixedPools();
  for (const pool of all) {
    const key = poolKey(pool);
    if (only.size && !only.has(pool.subject)) continue;
    const photos = await poolPhotos(pool, cache, LISTED);
    const kept: Photo[] = [];
    const failedBefore = Object.values(clipStats.failed).reduce((a, b) => a + b, 0);
    for (let i = 0; i < photos.length && kept.length < KEEP; i += BATCH) {
      const batch = photos.slice(i, i + BATCH);
      const shows = await Promise.all(batch.map((photo) => showsPool(photo, pool, cache)));
      kept.push(...batch.filter((_, j) => shows[j]));
    }
    pools[key] = kept.slice(0, KEEP);
    const failed = Object.values(clipStats.failed).reduce((a, b) => a + b, 0) - failedBefore;
    console.log(`${String(pools[key]!.length).padStart(3)} of ${String(photos.length).padStart(2)}  ${pool.subject}${failed ? `  (${failed} could not be fetched)` : ""}`);
    await cache.save();
  }
  const live = new Set(all.map(poolKey));
  for (const key of Object.keys(pools)) if (!live.has(key)) delete pools[key];
  await writeFile(POOL_FILE, JSON.stringify({ built: new Date().toISOString(), pools }, null, 1) + "\n");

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
