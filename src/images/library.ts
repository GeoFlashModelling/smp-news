import { readFile } from "node:fs/promises";
import { saveState } from "../lib/state-file.js";
import type { Photo } from "./wikimedia.js";

/** Long side, in pixels, before a photo may be kept for other stories. */
export const STORE_MIN = 800;
/** Shorter than this is too small to show. Between this and STORE_MIN, a photo may be shown once. */
export const SHOW_MIN = 400;
/** A place or object with a known date is stored only inside this many years. No date is allowed. */
export const PLACE_YEARS = 15;
/** A person is stored only when the date taken is known and inside this many years. */
export const PERSON_YEARS = 5;

export interface Holding {
  subject: string;
  photo: Photo;
  at: string;
  /** The story's report count when the photo was chosen: a story with more reports may deserve a better photo. */
  reports?: number;
}

/**
 * Proven photos, files that must not be used again, and the photo each story is still showing.
 * This file is not the 7-day search cache and it does not expire. Old `chosen:` memories are not this format.
 */
export interface PhotoLibrary {
  /**
   * 3: chosen by the picture model. A version 1 file keeps only its flags (owner, 21 Nov 2026). A version 1 or 2 file
   * drops its shown-once files: they were lost from their own stories after one edition (owner: clean slate, 21 Nov).
   */
  version: 3;
  proven: Record<string, Photo>;
  rejected: Record<string, string[]>;
  /** Shown once for that subject: too small, too old, or a person with no date. Not chosen again. */
  once: Record<string, string[]>;
  holding: Record<string, Holding>;
}

/** Photos held from before the picture model was told a wrong photo is worse than none are chosen again (owner, 21 Nov 2026). */
const STRICT_PICKS_FROM = "2026-11-21T00:37:00Z";

export interface PhotoFlag {
  story: string;
  file: string;
}

export function emptyLibrary(): PhotoLibrary {
  return { version: 3, proven: {}, rejected: {}, once: {}, holding: {} };
}

export function subjectKey(name: string): string {
  return name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The file name, so a thumbnail and the full-size file count as one picture. */
export function fileKey(src: string): string {
  let path = src.split("?")[0] ?? src;
  try {
    path = decodeURIComponent(path);
  } catch {
    // keep the raw path when the address is not encoded
  }
  const name = path.split("/").pop() ?? path;
  return name.replace(/^\d+px-/i, "").replace(/_/g, " ").toLowerCase();
}

function asPhoto(value: unknown): Photo | null {
  if (!value || typeof value !== "object") return null;
  const photo = value as Photo;
  if (typeof photo.subject !== "string" || typeof photo.src !== "string" || typeof photo.width !== "number") return null;
  return photo;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * Reads a library file. Any other shape, including the search cache and its `chosen:` entries, is an empty library.
 */
export function loadLibrary(raw: unknown): PhotoLibrary {
  const lib = emptyLibrary();
  if (!raw || typeof raw !== "object") return lib;
  const saved = raw as Partial<Omit<PhotoLibrary, "version">> & { version?: number };
  if (saved.version !== 1 && saved.version !== 2 && saved.version !== 3) return lib;
  for (const [key, value] of Object.entries(saved.rejected ?? {})) lib.rejected[key] = stringList(value);
  if (saved.version === 3) for (const [key, value] of Object.entries(saved.once ?? {})) lib.once[key] = stringList(value);
  // The rule-based picker's choices (version 1) are not kept: each story is chosen again by the picture model.
  if (saved.version === 1) return lib;
  for (const [key, value] of Object.entries(saved.proven ?? {})) {
    const photo = asPhoto(value);
    if (photo) lib.proven[key] = photo;
  }
  for (const [id, value] of Object.entries(saved.holding ?? {})) {
    if (!value || typeof value !== "object") continue;
    const held = value as Holding;
    if (typeof held.at === "string" && held.at < STRICT_PICKS_FROM) continue;
    const photo = asPhoto(held.photo);
    if (photo && typeof held.subject === "string") {
      lib.holding[id] = { subject: held.subject, photo, at: typeof held.at === "string" ? held.at : "", ...(typeof held.reports === "number" ? { reports: held.reports } : {}) };
    }
  }
  return lib;
}

export async function openLibrary(file: string): Promise<PhotoLibrary> {
  try {
    return loadLibrary(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return emptyLibrary();
  }
}

export async function saveLibrary(file: string, lib: PhotoLibrary): Promise<void> {
  await saveState(file, lib);
}

export function longEnoughToShow(photo: Photo): boolean {
  return Math.max(photo.width, photo.height, photo.originalWidth ?? 0, photo.originalHeight ?? 0) >= SHOW_MIN;
}

/** Whether this photo may become the permanent picture of its subject. A miss may still be shown once. */
export function canStore(photo: Photo, person: boolean, now: Date): boolean {
  const long = Math.max(photo.originalWidth ?? 0, photo.originalHeight ?? 0);
  if (long < STORE_MIN) return false;
  const year = now.getFullYear();
  if (person) return photo.taken != null && photo.taken <= year && year - photo.taken <= PERSON_YEARS;
  if (photo.taken == null) return true;
  return photo.taken <= year && year - photo.taken <= PLACE_YEARS;
}

export function isRejected(lib: PhotoLibrary, subject: string, src: string): boolean {
  const file = fileKey(src);
  return (lib.rejected[subjectKey(subject)] ?? []).includes(file) || (lib.rejected["*"] ?? []).includes(file);
}

export function isOnce(lib: PhotoLibrary, subject: string, src: string): boolean {
  return (lib.once[subjectKey(subject)] ?? []).includes(fileKey(src));
}

export function rejectFile(lib: PhotoLibrary, subject: string, src: string): void {
  const key = subjectKey(subject);
  const file = fileKey(src);
  const list = lib.rejected[key] ?? [];
  if (!list.includes(file)) list.push(file);
  lib.rejected[key] = list;
  const proven = lib.proven[key];
  if (proven && fileKey(proven.src) === file) delete lib.proven[key];
}

export function markOnce(lib: PhotoLibrary, subject: string, src: string): void {
  const key = subjectKey(subject);
  const file = fileKey(src);
  const list = lib.once[key] ?? [];
  if (!list.includes(file)) list.push(file);
  lib.once[key] = list;
}

/**
 * Start of an edition. A flag drops that story's photo and bans the file for its subject.
 * A photo still on a live story, and not flagged, becomes the permanent picture when it is large enough and recent enough.
 * A story that has left the edition does not donate its photo. A file that fails the bar was shown once and is not stored.
 */
function fileAlreadyRejected(lib: PhotoLibrary, src: string): boolean {
  const file = fileKey(src);
  return Object.values(lib.rejected).some((list) => list.includes(file));
}

export function settle(lib: PhotoLibrary, flags: PhotoFlag[], live: Set<string>, now: Date, personSubject: (subject: string) => boolean): void {
  for (const flag of flags) {
    const held = lib.holding[flag.story];
    if (held) {
      rejectFile(lib, held.subject, flag.file);
      if (fileKey(held.photo.src) === fileKey(flag.file)) delete lib.holding[flag.story];
      continue;
    }
    // A flag stays in the file for review. Applying it again must not ban that file for every subject.
    if (fileAlreadyRejected(lib, flag.file)) continue;
    const provenKey = Object.keys(lib.proven).find((key) => fileKey(lib.proven[key]?.src ?? "") === fileKey(flag.file));
    if (provenKey) {
      rejectFile(lib, provenKey, flag.file);
      continue;
    }
    rejectFile(lib, "*", flag.file);
  }
  for (const [id, held] of Object.entries(lib.holding)) {
    if (!live.has(id)) {
      delete lib.holding[id];
      continue;
    }
    if (isRejected(lib, held.subject, held.photo.src)) {
      delete lib.holding[id];
      continue;
    }
    // A pool photo, police vehicle or logo is shared by turns and vetted when its list is built; it is never a
    // subject's own picture. Until 28 Nov 2026 old or small ones were marked shown once: 576 of 3,727 saved pool
    // photos (27 of 29 United States, 21 of 60 WA mining) could never be given to another story.
    if (held.photo.standIn) continue;
    const person = held.photo.person === true || personSubject(held.subject);
    // Owner: a smaller or older file may be shown for that story. It stays on its story, never on another.
    if (!canStore(held.photo, person, now)) markOnce(lib, held.subject, held.photo.src);
    else lib.proven[subjectKey(held.subject)] = held.photo;
  }
}

/**
 * Undoes what `settle` did to stand-ins before 28 Nov 2026: shown-once marks on the given files (the saved pools')
 * and stand-ins proven as a subject's own picture. Returns how many marks went.
 */
export function freeStandIns(lib: PhotoLibrary, poolFiles: Set<string>): number {
  let freed = 0;
  for (const [key, files] of Object.entries(lib.once)) {
    const kept = files.filter((file) => !poolFiles.has(file));
    freed += files.length - kept.length;
    if (!kept.length) delete lib.once[key];
    else if (kept.length < files.length) lib.once[key] = kept;
  }
  for (const [key, photo] of Object.entries(lib.proven)) {
    if (!photo.standIn) continue;
    delete lib.proven[key];
    freed++;
  }
  return freed;
}

/** A story's own held photo may stay when it was shown once: only another story is kept from it. */
export function heldBlocked(lib: PhotoLibrary, subject: string, photo: Photo, used: Set<string>): boolean {
  return used.has(fileKey(photo.src)) || isRejected(lib, subject, photo.src);
}

export function blocked(lib: PhotoLibrary, subject: string, photo: Photo, used: Set<string>): boolean {
  const file = fileKey(photo.src);
  return used.has(file) || isRejected(lib, subject, photo.src) || isOnce(lib, subject, photo.src);
}
