import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { USER_AGENT } from "../lib/http.js";
import type { Story } from "../lib/stories.js";

/**
 * Owner, 22 Nov 2026: some pictures took a long time to load. The photos were linked from Wikimedia, whose servers
 * near Australia keep a little-viewed file only briefly: on 22 Nov 30 of the 157 home-page photos took 6 to 11 seconds
 * (all cache misses in Singapore) and two did not load. Each shown photo is now copied once into `CACHE_DIR` (kept
 * between editions by the workflow) and published with the site under `photos/`, served by GitHub Pages' own CDN.
 * A photo not fetched within the time allowed stays linked to Wikimedia and is fetched next edition. The licences
 * (CC BY, CC BY-SA, public domain) allow copies; the credit and the link to the file's page stay as they were.
 */
const CACHE_DIR = process.env.PHOTO_FILES ?? ".cache/photo-files";
const OUT_DIR = "photos";
/** All the fetching in one edition: the rest waits for the next. */
const BUDGET_MS = Number(process.env.PHOTO_HOST_MS ?? 120_000);
const TIMEOUT_MS = 20_000;
const AT_ONCE = 6;
/** A file unused this long is deleted from the cache. */
const KEEP_DAYS = 4;
const SMALLEST = 1024;

const EXT = /\.(jpe?g|png|webp|gif)$/i;

/** The file name a photo address is stored under. */
export function hostedName(url: string): string {
  const path = url.split("?")[0]!;
  const ext = path.match(EXT)?.[1]?.toLowerCase().replace("jpeg", "jpg") ?? "jpg";
  return `${createHash("sha1").update(url).digest("hex").slice(0, 16)}.${ext}`;
}

async function exists(file: string): Promise<boolean> {
  try {
    return (await stat(file)).size >= SMALLEST;
  } catch {
    return false;
  }
}

/** Fetches one photo into the cache: "ok", or why not ("429 upload.wikimedia.org", "timeout", "out of time"). */
async function fetchTo(url: string, file: string, until: number): Promise<string> {
  const left = until - Date.now();
  if (left <= 0) return "out of time";
  const host = new URL(url).hostname;
  try {
    const res = await fetch(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(Math.min(TIMEOUT_MS, left)) });
    if (!res.ok) return `${res.status} ${host}`;
    if (!(res.headers.get("content-type") ?? "").startsWith("image/")) return `not an image ${host}`;
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length < SMALLEST) return `empty ${host}`;
    await writeFile(file, body);
    return "ok";
  } catch (error) {
    return `${(error as Error).name === "TimeoutError" ? "timeout" : "failed"} ${host}`;
  }
}

/** Deletes cached files no edition has used for `KEEP_DAYS`, so the cache holds only what is shown. */
async function prune(used: Set<string>, now: Date): Promise<number> {
  let gone = 0;
  for (const name of await readdir(CACHE_DIR)) {
    if (used.has(name)) continue;
    const file = join(CACHE_DIR, name);
    if (now.getTime() - (await stat(file)).mtimeMs > KEEP_DAYS * 86_400_000) {
      await unlink(file);
      gone++;
    }
  }
  return gone;
}

/**
 * Fetches every shown photo (and the lead's large version) into the cache and returns each address's path on the
 * site, from its root. Addresses not fetched in time are left out: they stay linked. `copyHostedPhotos` then puts
 * the files into the built site.
 */
export async function hostPhotos(stories: Story[], now: Date): Promise<Map<string, string>> {
  await mkdir(CACHE_DIR, { recursive: true });
  const urls = [...new Set(stories.flatMap((s) => (s.photo ? [s.photo.src, s.photo.large] : [])).filter((u): u is string => Boolean(u && /^https?:/.test(u))))];
  const missing: string[] = [];
  for (const url of urls) if (!(await exists(join(CACHE_DIR, hostedName(url))))) missing.push(url);
  const until = Date.now() + BUDGET_MS;
  let next = 0;
  let fetched = 0;
  const why = new Map<string, number>();
  // Wikimedia answers GitHub's machines "429 Too Many Requests" after a hundred or two: a host that says so is left
  // alone until the next edition.
  const refused = new Set<string>();
  const worker = async () => {
    while (next < missing.length) {
      const url = missing[next++]!;
      const host = new URL(url).hostname;
      const result = refused.has(host) ? `waiting after 429 ${host}` : await fetchTo(url, join(CACHE_DIR, hostedName(url)), until);
      if (result === `429 ${host}`) refused.add(host);
      if (result === "ok") fetched++;
      else why.set(result, (why.get(result) ?? 0) + 1);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  const hosted = new Map<string, string>();
  const used = new Set<string>();
  for (const url of urls) {
    const name = hostedName(url);
    const cached = join(CACHE_DIR, name);
    if (!(await exists(cached))) continue;
    // Touched so the cache keeps what is still shown.
    await utimes(cached, now, now);
    hosted.set(url, `${OUT_DIR}/${name}`);
    used.add(name);
  }
  const gone = await prune(used, now);
  console.log(`Photos hosted with the site: ${hosted.size}/${urls.length} (fetched ${fetched} new, ${missing.length - fetched} left linked to the source${gone ? `, ${gone} old files removed` : ""}).`);
  if (why.size) console.log(`  not fetched: ${[...why].sort((a, b) => b[1] - a[1]).map(([reason, n]) => `${reason} ×${n}`).join(", ")}`);
  return hosted;
}

/** Puts the hosted photos into the built site (after it is written: building empties the folder first). */
export async function copyHostedPhotos(hosted: Map<string, string>, outDir: string): Promise<void> {
  await mkdir(join(outDir, OUT_DIR), { recursive: true });
  for (const path of new Set(hosted.values())) await copyFile(join(CACHE_DIR, path.slice(OUT_DIR.length + 1)), join(outDir, path));
}
