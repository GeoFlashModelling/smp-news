import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { ImageCache } from "./cache.js";
import { isRejected, openLibrary, saveLibrary, type PhotoLibrary } from "./library.js";
import type { PhotoCounts, PictureTrace } from "./select.js";

/** What each picture machine leaves for the publish job, beside its copies of the search cache and photo library. */
export interface PictureShard {
  owned: string[];
  counts: PhotoCounts;
  model: { calls: number; ms: number };
  trace?: PictureTrace;
}

/** "picked: 12, none: 40 …" for the edition log, from every machine's reasons. */
export function traceSummary(shards: PictureShard[]): string {
  const outcomes: Record<string, number> = {};
  for (const shard of shards) {
    for (const reason of Object.values(shard.trace?.why ?? {})) {
      const kind = reason.split(":")[0]!;
      outcomes[kind] = (outcomes[kind] ?? 0) + 1;
    }
  }
  return Object.entries(outcomes).sort((a, b) => b[1] - a[1]).map(([kind, n]) => `${kind} ${n}`).join(", ");
}

export const SHARD_FILES = { cache: "images.json", library: "photo-library.json", result: "result.json" };

function addAll(into: Record<string, string[]>, from: Record<string, string[]>): void {
  for (const [key, files] of Object.entries(from)) into[key] = [...new Set([...(into[key] ?? []), ...files])];
}

/**
 * Folds every picture machine's work into this edition's search cache and photo library. Each machine decided only
 * its own stories, so a story's held photo comes from the machine that owned it; what was proven, rejected or shown
 * once anywhere is kept. A machine that failed leaves nothing, and its stories keep last edition's photos.
 */
export async function mergePictureWork(dir: string, cacheFile: string, libraryFile: string, now: Date): Promise<PictureShard[]> {
  let folders: string[] = [];
  try {
    folders = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => join(dir, d.name));
  } catch {
    return [];
  }
  const cache = await ImageCache.open(cacheFile, now);
  const lib: PhotoLibrary = await openLibrary(libraryFile);
  const shards: PictureShard[] = [];
  for (const folder of folders) {
    let result: PictureShard;
    try {
      result = JSON.parse(await readFile(join(folder, SHARD_FILES.result), "utf8")) as PictureShard;
    } catch {
      continue;
    }
    shards.push(result);
    await cache.absorb(join(folder, SHARD_FILES.cache));
    const theirs = await openLibrary(join(folder, SHARD_FILES.library));
    for (const id of result.owned) {
      const held = theirs.holding[id];
      if (held) lib.holding[id] = held;
      else delete lib.holding[id];
    }
    Object.assign(lib.proven, theirs.proven);
    addAll(lib.rejected, theirs.rejected);
    addAll(lib.once, theirs.once);
  }
  // A flag one machine applied removed that proven photo there; the copy from before the edition must go too.
  for (const [key, photo] of Object.entries(lib.proven)) if (isRejected(lib, key, photo.src)) delete lib.proven[key];
  await cache.save();
  await saveLibrary(libraryFile, lib);
  return shards;
}
