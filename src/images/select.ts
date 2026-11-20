import { readFile } from "node:fs/promises";
import { isLegalRisk } from "../ai/legal-risk.js";
import type { Story } from "../lib/stories.js";
import { shotElsewhere } from "./assign.js";
import { ImageCache } from "./cache.js";
import { imageHints, titleAgrees } from "./hints.js";
import { isDeathStory, MEDICAL, confirmedPerson, deceasedName, medicalFile, violentDeath } from "./ideas.js";
import {
  blocked,
  canStore,
  fileKey,
  isOnce,
  isRejected,
  longEnoughToShow,
  markOnce,
  openLibrary,
  saveLibrary,
  settle,
  subjectKey,
  type PhotoFlag,
  type PhotoLibrary,
} from "./library.js";
import { groundedQuery, isPersonName, otherPerson, searchPhotos, type SearchBudget } from "./search.js";
import { findFiles, findPhotos, notAPhotoFile, type Photo } from "./wikimedia.js";

const COMMONS_SEARCHES_PER_EDITION = 300;
const OPENVERSE_SEARCHES_PER_EDITION = 60;
const SEARCH_MINUTES = 6;

export interface PhotoCounts {
  event: number;
  object: number;
  broad: number;
  /** Two stories never share a file. This stays zero. */
  shared: number;
  /** Photos refused for showing somewhere the story isn't about. */
  elsewhere: number;
  /** The caption vet is not used. This stays zero. */
  offPoint: number;
}

/** A quiet death can take a portrait or a medical photo. A shooting, stabbing or murder is searched like any other story. */
export function deathRoute(story: Story): "quiet" | "hints" {
  return isDeathStory(story) && !violentDeath(story) ? "quiet" : "hints";
}

function storyWords(story: Story): string {
  return [story.writeup?.summary?.headline, story.headline.title, ...story.items.slice(0, 8).map((item) => `${item.title} ${item.caption ?? ""} ${item.summary}`)]
    .filter(Boolean)
    .join(" ");
}

function hintsFor(story: Story): string[] {
  const caption = story.items
    .slice(0, 6)
    .map((item) => item.caption?.trim() ?? "")
    .filter(Boolean)
    .join(". ");
  const titles = [...story.items.slice(0, 6).map((item) => item.title), story.headline.title, story.writeup?.summary?.headline ?? ""].filter(Boolean);
  return imageHints({ titles, caption });
}

/** Commons graphics (logos, banners, warning signs) are PNG files or very wide strips; camera photos are JPEG. */
const PHOTO_FILE = /\.jpe?g$/i;
const WIDEST = 2.6;
const TALLEST = 0.45;

export function realPhoto(photo: Photo): boolean {
  if (notAPhotoFile(photo.src) || notAPhotoFile(photo.title ?? photo.subject)) return false;
  if (!PHOTO_FILE.test(fileKey(photo.src))) return false;
  const shape = photo.width / Math.max(1, photo.height);
  return shape <= WIDEST && shape >= TALLEST;
}

/**
 * The first hint that already has a proven photo wins, and nothing is searched for it.
 * Otherwise each hint is looked up in order. A file already on the page, rejected, or shown once is skipped.
 */
export async function chooseListed(
  hints: string[],
  lib: PhotoLibrary,
  findMore: (hint: string) => Promise<Photo[]>,
  ok: (photo: Photo, hint: string) => boolean,
  used: Set<string>,
): Promise<{ hint: string; photo: Photo } | null> {
  for (const hint of hints) {
    const proven = lib.proven[subjectKey(hint)];
    if (proven && !blocked(lib, hint, proven, used) && ok(proven, hint)) return { hint, photo: proven };
    for (const photo of await findMore(hint)) {
      if (!blocked(lib, hint, photo, used) && ok(photo, hint)) return { hint, photo };
    }
  }
  return null;
}

async function readFlags(file: string): Promise<PhotoFlag[]> {
  try {
    const raw = JSON.parse(await readFile(file, "utf8")) as { flags?: unknown };
    if (!Array.isArray(raw.flags)) return [];
    return raw.flags.filter((flag): flag is PhotoFlag => {
      if (!flag || typeof flag !== "object") return false;
      const row = flag as PhotoFlag;
      return typeof row.story === "string" && typeof row.file === "string";
    });
  } catch {
    return [];
  }
}

function keep(lib: PhotoLibrary, story: Story, subject: string, photo: Photo, person: boolean, now: Date): Photo {
  const stored = person ? { ...photo, person: true } : photo;
  if (canStore(stored, person, now)) lib.holding[story.id] = { subject, photo: stored, at: now.toISOString() };
  else markOnce(lib, subject, stored.src);
  return stored;
}

/**
 * One picture decision for the edition. Front-page stories choose first.
 * A held photo stays. A quiet death is a portrait or a medical photo. Everything else is a hint:
 * proven file, then Wikipedia, then Commons, then Openverse. Nothing matched leaves the story without a photo,
 * and the page draws the section artwork. No topic shelf and no section symbol.
 */
export async function selectPhotos(
  shown: Story[],
  searchCacheFile: string,
  libraryFile: string,
  flagsFile: string,
  now: Date,
  onFront: Story[] = [],
): Promise<{ photos: Map<string, Photo>; counts: PhotoCounts }> {
  const cache = await ImageCache.open(searchCacheFile, now);
  const lib = await openLibrary(libraryFile);
  const photos = new Map<string, Photo>();
  const counts: PhotoCounts = { event: 0, object: 0, broad: 0, shared: 0, elsewhere: 0, offPoint: 0 };
  const used = new Set<string>();
  const budget: SearchBudget = { commons: COMMONS_SEARCHES_PER_EDITION, openverse: OPENVERSE_SEARCHES_PER_EDITION, until: Date.now() + SEARCH_MINUTES * 60_000 };
  try {
    const live = new Set(shown.map((story) => story.id));
    settle(lib, await readFlags(flagsFile), live, now, isPersonName);
    const ordered: Story[] = [];
    const seen = new Set<string>();
    for (const story of [...onFront, ...shown]) {
      if (!live.has(story.id) || seen.has(story.id)) continue;
      seen.add(story.id);
      ordered.push(story);
    }

    for (const story of ordered) {
      const text = storyWords(story);
      const legal = isLegalRisk(story.items);
      const held = lib.holding[story.id];
      if (held && !blocked(lib, held.subject, held.photo, used) && titleAgrees(held.photo, held.subject, text) && fits(held.photo, story, text, legal)) {
        photos.set(story.id, held.photo);
        used.add(fileKey(held.photo.src));
        counts.event++;
        continue;
      }
      if (held) delete lib.holding[story.id];

      if (deathRoute(story) === "quiet") {
        const quiet = await quietDeath(story, lib, cache, now, used, legal);
        if (quiet) {
          photos.set(story.id, quiet.photo);
          used.add(fileKey(quiet.photo.src));
          if (quiet.kind === "portrait") {
            keep(lib, story, quiet.subject, quiet.photo, true, now);
            counts.event++;
          } else counts.broad++;
          continue;
        }
      }

      const chosen = await chooseListed(hintsFor(story), lib, (hint) => morePhotos(hint, text, legal, cache, budget), (photo, hint) => accept(photo, hint, story, text, legal, counts), used);
      if (!chosen) continue;
      const person = chosen.photo.person === true || isPersonName(chosen.hint);
      const photo = keep(lib, story, chosen.hint, chosen.photo, person, now);
      photos.set(story.id, photo);
      used.add(fileKey(photo.src));
      counts.event++;
    }
  } finally {
    await cache.save();
    await saveLibrary(libraryFile, lib);
  }
  return { photos, counts };
}

function fits(photo: Photo, story: Story, text: string, legal: boolean): boolean {
  if (!longEnoughToShow(photo) || !realPhoto(photo)) return false;
  if (otherPerson(photo, text)) return false;
  if (legal && (photo.person === true || isPersonName(photo.subject))) return false;
  return !shotElsewhere(photo, story);
}

function accept(photo: Photo, hint: string, story: Story, text: string, legal: boolean, counts: PhotoCounts): boolean {
  if (!titleAgrees(photo, hint, text) || !longEnoughToShow(photo) || !realPhoto(photo)) return false;
  if (otherPerson(photo, text) || (legal && (photo.person === true || isPersonName(photo.subject)))) return false;
  if (shotElsewhere(photo, story)) {
    counts.elsewhere++;
    return false;
  }
  return true;
}

async function morePhotos(hint: string, text: string, legal: boolean, cache: ImageCache, budget: SearchBudget): Promise<Photo[]> {
  if (!groundedQuery(hint, text)) return [];
  const person = isPersonName(hint);
  if (person && legal) return [];
  const photos: Photo[] = [];
  const wiki = person
    ? (await findPhotos([hint], "person", cache)).get(hint)
    : (await findPhotos([hint], "place", cache)).get(hint);
  // A person hint may only take the Wikipedia article of that name. A place hint must not be swapped for a person.
  if (wiki && person && isPersonName(wiki.subject)) photos.push({ ...wiki, person: true });
  if (wiki && !person && !isPersonName(wiki.subject)) photos.push(wiki);
  if (person) return photos;
  photos.push(...(await searchPhotos(hint, cache, budget)));
  return photos;
}

async function quietDeath(
  story: Story,
  lib: PhotoLibrary,
  cache: ImageCache,
  now: Date,
  used: Set<string>,
  legal: boolean,
): Promise<{ photo: Photo; kind: "portrait" | "medical"; subject: string } | null> {
  const titles = [story.writeup?.summary?.headline, story.headline.title, ...story.items.slice(0, 5).map((item) => item.title)].filter((title): title is string => Boolean(title));
  const name = titles.map((title) => deceasedName(title)).find((found): found is string => Boolean(found)) ?? null;
  if (name && !legal) {
    const found = (await findPhotos([name], "person", cache)).get(name) ?? null;
    const text = storyWords(story);
    if (
      found &&
      found.description &&
      confirmedPerson(story, found.description, now) &&
      !isRejected(lib, name, found.src) &&
      !isOnce(lib, name, found.src) &&
      !used.has(fileKey(found.src)) &&
      fits({ ...found, person: true }, story, text, legal)
    ) {
      return { photo: { ...found, person: true }, kind: "portrait", subject: name };
    }
  }
  const row = MEDICAL.find((item) => item.file === medicalFile(story)) ?? MEDICAL[MEDICAL.length - 1];
  if (!row) return null;
  const photo = (await findFiles(new Map([[row.file, row.caption]]), cache)).get(row.file) ?? null;
  if (!photo || used.has(fileKey(photo.src)) || isRejected(lib, "*", photo.src)) return null;
  return { photo, kind: "medical", subject: row.caption };
}
