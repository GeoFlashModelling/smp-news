import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isLegalRisk } from "../ai/legal-risk.js";
import type { Story } from "../lib/stories.js";
import { ImageCache } from "./cache.js";
import { attackDeath, confirmedPerson, deceasedName, isDeathStory, medicalRows, violentDeath } from "./death.js";
import { PICTURE_MODEL, pickPhoto, pictureModel, pictureSearches, storyForModel, type PictureModel } from "./ollama.js";
import { looker, lookedWrong, looksRight } from "./look.js";
import { shotElsewhere } from "./place.js";
import {
  blocked,
  canStore,
  freeStandIns,
  heldBlocked,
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
import { isPersonName, otherPerson, searchPhotos, usableQuery, type SearchBudget } from "./search.js";
import { clipStats, photoScores } from "./clip.js";
import { isCrimeStory, isPoliceStandIn, looksLikePolice, oldPoliceStandIn, policeOf, policePhotos, storyOrder } from "./standin.js";
import { ladderPools, poolChoices, savedPoolFiles, showsPool, stillInPool } from "./ladder.js";
import { entityLogos, entityPhotos, isBroad, prefetchEntities, storyEntities, type Entity } from "./wikidata.js";
import { findFiles, findPhotos, notAPhotoFile, type Photo } from "./wikimedia.js";

/**
 * The picture machines choose at the same time and cannot see each other's new picks, so two could give one pool
 * photo to two stories, and the publish run shows it only once (28 Nov 2026: 13 files, the Video games and Mining
 * pools' busy stories left with the section artwork). Each machine tries its own share of a shared list first.
 */
function ownShare(src: string, shard: { index: number; count: number } | undefined): boolean {
  if (!shard || shard.count < 2) return true;
  return parseInt(createHash("sha1").update(fileKey(src)).digest("hex").slice(0, 8), 16) % shard.count === shard.index;
}

function ownShareFirst<T>(files: T[], src: (file: T) => string, shard: { index: number; count: number } | undefined): T[] {
  if (!shard || shard.count < 2) return files;
  const mine = (file: T) => ownShare(src(file), shard);
  return [...files.filter(mine), ...files.filter((file) => !mine(file))];
}

const COMMONS_SEARCHES_PER_EDITION = 300;
const OPENVERSE_SEARCHES_PER_EDITION = 60;
const SEARCH_MINUTES = 11;
const RETRY_NO_PICK_MS = 3 * 3_600_000;
/** A logo thumbnail narrower than this is a tiny icon. */
const LOGO_WIDTH = 200;
/** Photos of one related pool CLIP looks at for a story before it tries the next pool. */
const POOL_CHECKS = 4;
/** Raise when the choosing changes: an earlier "none" then no longer holds a story back. */
const PICKER = 8;
/** Stories worked on at once: one waits for Commons or Wikipedia while the model reads the other. */
const IN_FLIGHT = 2;

export interface PictureOptions {
  /** Front-page stories, which choose first. */
  onFront?: Story[];
  /** This machine's share of the stories (index of count), when several machines choose pictures at once. */
  shard?: { index: number; count: number };
  /** The model's time; 0 keeps held photos and death-story photos only. */
  minutes?: number;
  /** Record every photo weighed (`trace.seen`), for measuring. */
  detail?: boolean;
}

export interface PictureRun {
  photos: Map<string, Photo>;
  counts: PhotoCounts;
  /** Stories this run was responsible for. */
  owned: string[];
  model: { calls: number; ms: number };
  trace: PictureTrace;
}

/** Why each story has its photo or none, and where candidate searches and photos were lost (`npm run picture-check`). */
export interface PictureTrace {
  why: Record<string, string>;
  lost: Record<string, number>;
  /** With `detail`: every photo weighed for each story, and why it was refused ("" when offered to the model). */
  seen?: Record<string, { photo: Photo; refused: string }[]>;
}

export interface PhotoCounts {
  /** Photos of the story's subject, place or thing. */
  event: number;
  /** Medical photos on stories about a death. */
  broad: number;
  /** Photos refused for showing somewhere the story isn't about. */
  elsewhere: number;
  /** Crime stories given their state's police vehicle (`standin.ts`). */
  standIn: number;
  /** Stories given the logo of a company or product they name, having found no photo. */
  logo: number;
  /** Stories given a photo of their topic or place (`ladder.ts`). */
  related: number;
}

/** A quiet death can take a portrait or a medical photo. A shooting, stabbing, murder or attack is searched like any other story. */
export function deathRoute(story: Story): "quiet" | "hints" {
  return isDeathStory(story) && !attackDeath(story) ? "quiet" : "hints";
}

/** A held police vehicle goes once a rule change means a fresh pick would not reach it: no longer a crime, or now a quiet death. */
export function policeOutgrown(story: Story, held: Photo, legal: boolean): boolean {
  return isPoliceStandIn(held) && (!isCrimeStory(story, legal) || deathRoute(story) === "quiet" || oldPoliceStandIn(held));
}

function storyWords(story: Story): string {
  return [story.writeup?.summary?.headline, story.headline.title, ...story.items.slice(0, 8).map((item) => `${item.title} ${item.caption ?? ""} ${item.summary}`)]
    .filter(Boolean)
    .join(" ");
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

const PER_SEARCH = 2;
const MAX_CANDIDATES = 8;

/**
 * The photos put to the model, in search order. A search whose subject already has a proven photo offers that photo
 * and is not searched again. Otherwise its first few safe results are offered. A file already on the page, rejected,
 * or shown once is never offered.
 */
export async function gatherCandidates(
  searches: string[],
  lib: PhotoLibrary,
  findMore: (search: string) => Promise<Photo[]>,
  ok: (photo: Photo) => boolean,
  used: Set<string>,
  lose: (reason: string) => void = () => {},
): Promise<{ hint: string; photo: Photo }[]> {
  const offered: { hint: string; photo: Photo }[] = [];
  const offer = (hint: string, photo: Photo): boolean => {
    if (offered.length >= MAX_CANDIDATES || offered.some((o) => fileKey(o.photo.src) === fileKey(photo.src))) return false;
    if (blocked(lib, hint, photo, used)) {
      if (used.has(fileKey(photo.src))) lose("photo: on the page already");
      else if (isRejected(lib, hint, photo.src)) lose("photo: flagged on the desk");
      else lose("photo: shown once before");
      return false;
    }
    if (!ok(photo)) return false;
    offered.push({ hint, photo });
    return true;
  };
  for (const search of searches) {
    if (offered.length >= MAX_CANDIDATES) break;
    const proven = lib.proven[subjectKey(search)];
    if (proven && offer(search, proven)) continue;
    let taken = 0;
    const found = await findMore(search);
    if (!found.length) lose("search: found nothing");
    for (const photo of found) {
      if (taken >= PER_SEARCH) break;
      if (offer(search, photo)) taken++;
    }
  }
  return offered;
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
  lib.holding[story.id] = { subject, photo: stored, at: now.toISOString(), reports: story.items.length };
  if (!canStore(stored, person, now)) markOnce(lib, subject, stored.src);
  return stored;
}

/**
 * One picture decision for the edition. Front-page stories choose first.
 * A held photo stays. A quiet death is a portrait or a medical photo. For everything else the picture model writes
 * searches; each is a proven file or a Wikipedia, Commons or Openverse search; the safe photos found, with the photos
 * of what the story names (Wikidata), are put to the model, which picks one or none. A story the model may not read,
 * or could not answer for, takes the first fitting photo of something it names. No pick leaves the section artwork,
 * and the story is tried again next edition.
 */
export async function selectPhotos(
  shown: Story[],
  searchCacheFile: string,
  libraryFile: string,
  flagsFile: string,
  now: Date,
  options: PictureOptions = {},
): Promise<PictureRun> {
  const minutes = options.minutes ?? SEARCH_MINUTES;
  const shards = options.shard?.count ?? 1;
  const cache = await ImageCache.open(searchCacheFile, now);
  const lib = await openLibrary(libraryFile);
  const photos = new Map<string, Photo>();
  const counts: PhotoCounts = { event: 0, broad: 0, elsewhere: 0, standIn: 0, logo: 0, related: 0 };
  const used = new Set<string>();
  // Openverse allows few requests, so machines working at once share one edition's allowance.
  const budget: SearchBudget = { commons: COMMONS_SEARCHES_PER_EDITION, openverse: Math.floor(OPENVERSE_SEARCHES_PER_EDITION / shards), until: Date.now() + minutes * 60_000 };
  const model = pictureModel(minutes);
  const eye = minutes > 0 ? looker() : null;
  const front = new Set((options.onFront ?? []).map((s) => s.id));
  const trace: PictureTrace = { why: {}, lost: {}, ...(options.detail ? { seen: {} } : {}) };
  const lose = (reason: string) => (trace.lost[reason] = (trace.lost[reason] ?? 0) + 1);
  const dropped: string[] = [];
  let repaired = 0;
  let filled = 0;
  let owned: Story[] = [];
  try {
    const live = new Set(shown.map((story) => story.id));
    settle(lib, await readFlags(flagsFile), live, now, isPersonName);
    const freed = freeStandIns(lib, await savedPoolFiles());
    if (freed) console.log(`Freed ${freed} saved-pool photos marked shown once, or stand-ins kept as a subject's own photo.`);
    const ordered = [...new Map([...(options.onFront ?? []), ...shown].filter((s) => live.has(s.id)).map((s) => [s.id, s])).values()];
    owned = options.shard ? ordered.filter((_, i) => i % shards === options.shard!.index) : ordered;
    if (minutes > 0) await prefetchEntities(owned, cache);
    // Another machine's stories keep their held photos: this one must not take those files.
    const mine = new Set(owned.map((s) => s.id));
    for (const story of ordered) {
      const held = lib.holding[story.id];
      if (!mine.has(story.id) && held) used.add(fileKey(held.photo.src));
    }

    const standIns = new Map<string, () => Promise<void>>();
    const choose = async (story: Story): Promise<void> => {
      const text = storyWords(story);
      const legal = isLegalRisk(story.items);
      const why = (reason: string) => (trace.why[story.id] = reason);
      const seen: { photo: Photo; refused: string }[] | null = trace.seen ? (trace.seen[story.id] = []) : null;
      const note = (photo: Photo, refused: string) => seen?.push({ photo, refused });
      const take = (photo: Photo): boolean => {
        // Checked again after every wait: the other story in flight may have taken the file meanwhile.
        if (used.has(fileKey(photo.src))) {
          why("none: another story took the file meanwhile");
          return false;
        }
        photos.set(story.id, photo);
        used.add(fileKey(photo.src));
        return true;
      };
      /**
       * A crime story's vague photo: its state's police vehicle (`standin.ts`), the first that fits. It is vague on
       * purpose, so the photo check (does it show this story?) would refuse it every time: CLIP checks it is a police car.
       */
      const standIn = async (story: Story): Promise<Photo | null> => {
        for (const photo of ownShareFirst(await policePhotos(story, cache), (p) => p.src, options.shard)) {
          if (blocked(lib, photo.subject, photo, used) || !longEnoughToShow(photo) || !realPhoto(photo)) continue;
          if (await looksLikePolice(photo, cache)) return photo;
        }
        return null;
      };
      /**
       * A related photo (`ladder.ts`): its topic, else its place, from the first pool with a free file that shows it.
       * `savedOnly`: only the saved pools, whose photos were checked when they were built (no CLIP or search needed).
       */
      const related = async (story: Story, crime: boolean, savedOnly = false): Promise<Photo | null> => {
        for (const pool of ladderPools(story, await storyEntities(story, cache), crime)) {
          const { photos, checked } = await poolChoices(pool, cache, savedOnly);
          if (savedOnly && !checked) continue;
          let checks = 0;
          // A saved pool's files are split between the picture machines with no overflow: two machines giving one file
          // to two stories lost both at publish (Technology, 28 Nov 2026). The publishing run hands out what is left.
          const order = ownShareFirst(storyOrder(story.id, photos, (p) => p.src), (p) => p.src, options.shard);
          for (const photo of checked && minutes > 0 ? order.filter((p) => ownShare(p.src, options.shard)) : order) {
            if (blocked(lib, pool.subject, photo, used)) continue;
            if (checked || (await showsPool(photo, pool, cache))) return photo;
            if (++checks >= POOL_CHECKS) break;
          }
        }
        return null;
      };
      /** The logo of the first company, product or team the story names that is free and passes the check. */
      const logoFor = async (story: Story): Promise<Photo | null> => {
        for (const { photo } of await entityLogos(await storyEntities(story, cache), cache)) {
          if (blocked(lib, photo.subject, photo, used) || photo.width < LOGO_WIDTH || lookedWrong(cache, story.id, photo)) continue;
          if (await looked(photo)) return photo;
        }
        return null;
      };
      // A front-page photo is looked at before it is shown, once per story and file (held photos from before too).
      const looked = async (photo: Photo): Promise<boolean> => {
        const told = front.has(story.id) && eye ? storyForModel(story) : null;
        return !told || (await looksRight(eye!, cache, story.id, story.writeup?.summary?.headline ?? story.headline.title, told, photo)) !== false;
      };
      const held = lib.holding[story.id];
      // Owner, 21 Nov 2026: a photo, once found, stays while the story runs, so only new stories search. A front-page
      // story showing a related photo, police vehicle or logo tries once more for a real photo when it gains reports.
      // Owner, 28 Nov 2026: a vague photo must not stick for the story's life, so a front-page story tries again for a
      // real one every few hours too (the model's "none" is not asked again sooner anyway).
      const grew = held !== undefined && (heldGrew(held, story) || (held.photo.standIn === true && now.getTime() - Date.parse(held.at) >= RETRY_NO_PICK_MS));
      // A related photo from a pool the story no longer reaches (a rule changed: "Premier League" is not politics) goes.
      // So does one its saved pool no longer offers (pruned, or named for an event).
      const heldPool = held?.photo.related === true ? ladderPools(story, await storyEntities(story, cache), isCrimeStory(story, legal)).find((p) => p.subject === held.subject) : undefined;
      // A police vehicle goes too when a rule changed: a video game's launch is no crime, a racer's death takes the medical photo.
      const stale =
        (held?.photo.related === true && (!heldPool || (await stillInPool(heldPool, (src) => fileKey(src) === fileKey(held.photo.src))) === false)) ||
        (held !== undefined && policeOutgrown(story, held.photo, legal));
      if (held?.photo.standIn && !stale && !(minutes > 0 && grew && front.has(story.id)) && !heldBlocked(lib, held.subject, held.photo, used)) {
        why(`${held.photo.related ? "related" : held.photo.logo ? "logo" : "stand-in"}: "${held.subject}"`);
        if (take(held.photo)) {
          if (held.photo.related) counts.related++;
          else if (held.photo.logo) counts.logo++;
          else counts.standIn++;
        }
        return;
      }
      const refusal = held && !held.photo.standIn ? heldRefusal(held, story, text, legal, lib, used) : null;
      if (held && !held.photo.standIn && !refusal && (await looked(held.photo))) {
        why(`kept: "${held.subject}"`);
        if (take(held.photo)) counts.event++;
        return;
      }
      // The picture machines' picks should all stay at publish; one dropped here means the two sets of rules differ.
      if (held && minutes <= 0) dropped.push(`${story.id} "${held.subject}": ${refusal ?? (held.photo.standIn ? (stale ? "rule changed" : "file taken by another story") : "refused by the photo check")}`);
      if (held) delete lib.holding[story.id];

      if (deathRoute(story) === "quiet") {
        const quiet = await quietDeath(story, lib, cache, now, used, legal);
        if (quiet) why(`death: ${quiet.kind} "${quiet.subject}"`);
        if (quiet && take(quiet.photo)) {
          if (quiet.kind === "portrait") {
            keep(lib, story, quiet.subject, quiet.photo, true, now);
            counts.event++;
          } else counts.broad++;
          return;
        }
      }

      // The publishing run (no picture time) keeps what the picture machines chose and searches nothing new. A story
      // whose held photo it dropped (most often a file two machines gave to two stories) takes a free photo from a
      // saved pool, after every story has kept its own, rather than the section artwork. So does a story the picture
      // machines left without one: each machine offers only its own share of the saved pools.
      if (minutes <= 0) {
        why("none: no picture time in this run");
        if (deathRoute(story) !== "quiet") standIns.set(story.id, async () => {
          const vague = await related(story, isCrimeStory(story, legal), true);
          if (!vague || !take(vague)) return;
          why(`related: "${vague.subject}" (${held ? "in place of a dropped photo" : "left by the picture machines"})`);
          counts.related++;
          if (held) repaired++;
          else filled++;
          lib.holding[story.id] = { subject: vague.subject, photo: vague, at: now.toISOString(), reports: story.items.length };
        });
        return;
      }
      const declined = cache.get<{ at: string; reports: number; picker?: number }>(`nopick:${story.id}`);
      const waiting = declined?.picker === PICKER && declined.reports === story.items.length && now.getTime() - Date.parse(declined.at) < RETRY_NO_PICK_MS;
      const chosen = await chooseByModel(story, text, legal, lib, cache, budget, model, used, counts, looked, why, lose, note, now, waiting);
      // The model read the story and found nothing suitable: wait for new reports or a few hours before asking again.
      if (chosen === "none") cache.set(`nopick:${story.id}`, { at: now.toISOString(), reports: story.items.length, picker: PICKER });
      if (!chosen || chosen === "none") {
        // Given out after every story has chosen, one story at a time in reading order, so two stories on the same
        // topic or place take the same files every edition.
        // A crime story takes its police vehicle, else a court or its place; any other story a photo of its topic or
        // place, else the logo of a company or product it names (owner: a photo first, the logo only after).
        standIns.set(story.id, async () => {
          const crime = isCrimeStory(story, legal);
          const vague = (crime ? await standIn(story) : null) ?? (await related(story, crime)) ?? (crime ? null : await logoFor(story));
          if (vague && take(vague)) {
            const kind = vague.related ? "related" : vague.logo ? "logo" : "stand-in";
            why(`${kind}: "${vague.subject}"`);
            if (kind === "related") counts.related++;
            else if (kind === "logo") counts.logo++;
            else counts.standIn++;
            lib.holding[story.id] = { subject: vague.subject, photo: vague, at: now.toISOString(), reports: story.items.length };
          }
        });
        return;
      }
      if (used.has(fileKey(chosen.photo.src))) {
        why("none: another story took the file meanwhile");
        return;
      }
      why(`${chosen.by === "model" ? "picked" : "named"}: "${chosen.hint}"`);
      const person = chosen.photo.person === true || (!chosen.photo.entity && isPersonName(chosen.hint));
      const photo = keep(lib, story, chosen.hint, chosen.photo, person, now);
      if (take(photo)) counts.event++;
    };

    // Front-page stories start first; each worker takes the next story in reading order.
    // One story's error (a malformed file name crashed a whole machine, 22 Nov 2026) costs only that story its photo.
    const alone = async (story: Story, step: () => Promise<void> | undefined) => {
      try {
        await step();
      } catch (err) {
        trace.why[story.id] = `none: error ${err instanceof Error ? err.message : String(err)}`;
        console.log(`Picture for ${story.id} failed: ${err instanceof Error ? err.message : err}`);
      }
    };
    let next = 0;
    const worker = async () => {
      while (next < owned.length) {
        const story = owned[next++]!;
        await alone(story, () => choose(story));
      }
    };
    await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, owned.length) }, worker));
    for (const story of owned) await alone(story, () => standIns.get(story.id)?.());
    if (dropped.length) console.log(`Held photos dropped at publish (${dropped.length}, ${repaired} given a saved-pool photo instead): ${dropped.join("; ")}.`);
    if (filled) console.log(`Saved-pool photos given at publish to stories the picture machines left without one: ${filled}.`);
    if (minutes > 0) {
      const each = model.calls ? (model.ms / model.calls / 1000).toFixed(1) : "0";
      console.log(`Picture model ${PICTURE_MODEL}: ${model.calls} calls, ${each} s each${model.down ? ", unavailable" : ""}${Date.now() > model.until ? ", stopped at the time limit" : ""}.`);
      const lost = Object.entries(clipStats.failed).map(([reason, n]) => `${reason} ${n}`).join(", ");
      if (clipStats.read || lost) console.log(`CLIP read ${clipStats.read} photos${lost ? `; could not read: ${lost}` : ""}.`);
      if (eye?.services.length) {
        const by = Object.entries(eye.by).map(([name, n]) => `${name} ${n}`).join(", ") || "none answered";
        console.log(`Photo check on front-page photos: ${eye.asked} looked at (${by}), ${eye.refused} refused.`);
      }
    }
  } finally {
    await cache.save();
    await saveLibrary(libraryFile, lib);
  }
  return { photos, counts, owned: owned.map((s) => s.id), model: { calls: model.calls, ms: model.ms }, trace };
}

function fits(photo: Photo, story: Story, text: string, legal: boolean): boolean {
  if (!longEnoughToShow(photo) || !realPhoto(photo)) return false;
  if (showsOther(photo, text)) return false;
  if (legal && showsPerson(photo)) return false;
  return !shotElsewhere(photo, story);
}

/**
 * The photo shows someone the story does not name. A photo of something the story names (`photo.entity`) was matched
 * to the story already: "Qantas Airways" is not a person's name missing from a Qantas story.
 */
function showsOther(photo: Photo, text: string): boolean {
  return !photo.entity && otherPerson(photo, text);
}

function showsPerson(photo: Photo): boolean {
  return photo.person === true || (!photo.entity && isPersonName(photo.subject));
}

const LINKING = new Set(["the", "and", "for", "of", "in", "on", "at", "to", "by", "an", "or", "with", "from", "into", "over"]);

/**
 * A held photo stays while the story still talks about what it was found for; a story that drifted chooses again.
 * Never stricter than the choosing (`accept`, `safeSearches`): the publish run re-checks every held photo and drops
 * what fails, so a stricter rule here threw away good picks every edition and sent the story back to searching
 * (28 Nov 2026: "oil tanker" on a Brent story never saying "tanker", "KFC", "NBA" and "GBA" being under 4 letters).
 * One word of the search must still be in the story (an acronym counts) and its capitalised words all must.
 */
export function stillAbout(subject: string, text: string): boolean {
  const have = new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u));
  const words = subject
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => (w.length >= 3 || /^\p{Lu}{2}$/u.test(w)) && !LINKING.has(w.toLowerCase()))
    .map((w) => w.toLowerCase());
  const said = words.some((w) => have.has(w) || have.has(`${w}s`) || (w.endsWith("s") && have.has(w.slice(0, -1))));
  return said && groundedSearch(subject, text);
}

/** Why a held event photo can no longer stay, or null when it stays. */
function heldRefusal(held: { subject: string; photo: Photo }, story: Story, text: string, legal: boolean, lib: PhotoLibrary, used: Set<string>): string | null {
  if (heldBlocked(lib, held.subject, held.photo, used)) return "flagged, shown once or on the page already";
  if (!stillAbout(held.subject, text)) return "the story no longer talks about it";
  if (!fits(held.photo, story, text, legal)) return "no longer fits (person, place or size)";
  return null;
}

const MODEL_SEARCHES = 3;
const PICKS_CHECKED = 2;
const PEOPLE_OFFERED = 2;
/** A person's portrait is offered when two reports, or the written headline, name them. */
const PERSON_MENTIONS = 2;

/** The story has gained reports since its photo was held; a photo held before counts were kept has its one retry. */
export function heldGrew(held: { reports?: number }, story: Story): boolean {
  return held.reports === undefined || story.items.length > held.reports;
}

/** Named often enough to offer their portrait; a story with one report has only its headline to name them. */
export function namedEnough(person: Entity, story: Story): boolean {
  return person.mentions >= Math.min(PERSON_MENTIONS, story.items.length);
}
/**
 * A named photo taken without the model's pick must match the story's first line at least this well (CLIP cosine).
 * Measured 21 Nov on 126 front-page stories: right subjects 0.21–0.33 (Bayer's own photo 0.19), wrong matches below
 * 0.20 (Cummins the engine maker on a cricket story, Myer on a David Jones story, a state's map).
 */
const NAMED_MATCH = 0.2;

function firstLine(told: string): string {
  return told.split("\n")[0]!.replace(/^- /, "");
}

/** Capitalised words the model put in a search must be in the story: "Debenhams" is not David Jones. */
export function groundedSearch(search: string, text: string): boolean {
  const lower = text.toLowerCase();
  return search.split(/\s+/).every((word) => !/^\p{Lu}/u.test(word) || lower.includes(word.toLowerCase().replace(/['’]s$/u, "")));
}

const NAME_RUN = /\p{Lu}[\p{L}'’.-]+(?:\s+\p{Lu}[\p{L}'’.-]+){1,2}/gu;

/** The search contains a person's full name ("James Hollands memorial"), not a place ("Cape Town cricket stadium"). */
function namesPerson(search: string): boolean {
  return [...search.matchAll(NAME_RUN)].some((m) => isPersonName(m[0]));
}

/**
 * The model's searches that may be run: no incident, nothing the story does not name. A person's name may be searched
 * (the photo must then show that person, `otherPerson`), except in a careful story (a death or a legal risk), where
 * the picture stays general.
 */
export function safeSearches(searches: string[], text: string, careful: boolean): string[] {
  return searches.filter((s) => usableQuery(s) && groundedSearch(s, text) && !(careful && namesPerson(s))).slice(0, MODEL_SEARCHES);
}

/**
 * The photos of what the story names (`wikidata.ts`), in the order they are offered: things and places first, then
 * people named in two reports or the only one (not in a careful story), then whole states and countries last.
 */
export async function namedCandidates(
  story: Story,
  careful: boolean,
  cache: ImageCache,
  now: Date,
): Promise<{ photos: Map<string, Photo>; broad: Set<string> }> {
  const entities = await storyEntities(story, cache);
  const photos = await entityPhotos(entities, cache, now);
  const pick = (want: (e: Entity) => boolean) => entities.filter((e) => want(e) && photos.has(e));
  const people = careful ? [] : pick((e) => e.kind === "person" && namedEnough(e, story)).slice(0, PEOPLE_OFFERED);
  const broad = pick((e) => e.kind !== "person" && isBroad(e));
  const order = [...pick((e) => e.kind !== "person" && !isBroad(e)), ...people, ...broad];
  return { photos: new Map(order.map((e) => [e.name, photos.get(e)!])), broad: new Set(broad.map((e) => e.name)) };
}

/**
 * The model writes searches; their safe photos and the photos of what the story names are put to the model, which
 * picks one or none ("none"). A story no outlet lets AI read, or one the model could not answer for, takes the first
 * fitting photo of something it names (not a whole state or country). Null when there is nothing to show yet.
 */
async function chooseByModel(
  story: Story,
  text: string,
  legal: boolean,
  lib: PhotoLibrary,
  cache: ImageCache,
  budget: SearchBudget,
  model: PictureModel,
  used: Set<string>,
  counts: PhotoCounts,
  looked: (photo: Photo) => Promise<boolean>,
  why: (reason: string) => void,
  lose: (reason: string) => void,
  note: (photo: Photo, refused: string) => void,
  now: Date,
  waiting: boolean,
): Promise<{ hint: string; photo: Photo; by: "model" | "name" } | "none" | null> {
  const careful = legal || isDeathStory(story);
  const { photos: named, broad } = await namedCandidates(story, careful, cache, now);
  const fitting = (photo: Photo) => {
    let refused = "";
    const tell = (reason: string) => {
      refused = reason;
      lose(reason);
    };
    const ok = lookedWrong(cache, story.id, photo) ? (tell("photo: refused by the photo check before"), false) : accept(photo, story, text, legal, counts, tell);
    note(photo, refused);
    return ok;
  };
  const told = storyForModel(story);
  /**
   * The photo of something the story names, when the model would not pick: the one whose pixels best match the
   * story's first line (`clip.ts`), and none that match it poorly. Without words to compare, whole states and
   * countries are left out and the first fitting photo is taken.
   */
  const bestNamed = async (offered: { hint: string; photo: Photo }[], reason: string) => {
    let order = offered.filter((o) => o.photo.entity && (told || !broad.has(o.hint)));
    const scores = told && order.length ? await photoScores(firstLine(told), order.map((o) => o.photo.src)) : null;
    if (scores) {
      const scored = order.map((o, i) => ({ o, score: scores[i] ?? null }));
      for (const s of scored) if (s.score === null || s.score < NAMED_MATCH) lose("photo: named photo does not look like the story");
      order = scored.filter((s) => s.score !== null && s.score >= NAMED_MATCH).sort((a, b) => b.score! - a.score!).map((s) => s.o);
    } else if (told) order = order.filter((o) => !broad.has(o.hint));
    for (const o of order) if (await looked(o.photo)) return { ...o, by: "name" as const };
    why(reason);
    return null;
  };
  const byName = async (reason: string) => {
    const hints = [...named.keys()].filter((hint) => told || !broad.has(hint));
    return bestNamed(await gatherCandidates(hints, lib, async (hint) => [named.get(hint)!], fitting, used, lose), reason);
  };
  if (!told) return byName("none: no outlet lets AI read it, and nothing it names has a fitting photo");
  // The model said none in an earlier edition: it is not asked again yet, but what the story names may still fit.
  if (waiting) return byName("none: waiting after an earlier none");
  const searches = await pictureSearches(model, told);
  if (!searches) return byName("none: the model gave no searches (time up or unavailable)");
  const safe = safeSearches(searches, text, careful);
  for (const search of searches) {
    if (safe.includes(search)) continue;
    if (!usableQuery(search)) lose("search: incident or person word");
    else if (!groundedSearch(search, text)) lose("search: a capitalised word not in the story");
    else if (careful && namesPerson(search)) lose("search: a person's name in a death or legal story");
    else lose("search: more than three");
  }
  const hints = [...named.keys()];
  const offered = await gatherCandidates(
    [...hints.filter((h) => !broad.has(h)), ...safe.filter((s) => !named.has(s)), ...hints.filter((h) => broad.has(h))],
    lib,
    async (hint) => (named.has(hint) ? [named.get(hint)!] : morePhotos(hint, legal, cache, budget)),
    fitting,
    used,
    lose,
  );
  if (!offered.length) {
    why(`none: nothing to offer from ${safe.length} searches and ${named.size} named things`);
    return "none";
  }
  // A pick the photo check refuses is taken out and the model picks again from the rest.
  for (let tries = 0; tries < PICKS_CHECKED && offered.length; tries++) {
    const pick = await pickPhoto(model, told, offered.map((o) => o.photo));
    if (pick === null) return bestNamed(offered, "none: the model gave no pick (time up or unavailable)");
    // The model reads only file names and is cautious: a photo of something the story names may still stand.
    if (pick === 0) return (await bestNamed(offered, `none: the model said none of ${offered.length}`)) ?? "none";
    const chosen = offered[pick - 1]!;
    if (await looked(chosen.photo)) return { ...chosen, by: "model" };
    offered.splice(pick - 1, 1);
  }
  return (await bestNamed(offered, "none: the photo check refused the picks")) ?? "none";
}

const PLAIN = new Set(["with", "from", "that", "this", "they", "their", "there", "into", "over", "under", "after", "before", "about", "photo", "image", "view", "near", "side", "front", "main", "first", "last", "year", "years", "new", "old"]);

/**
 * The photo's own title shares a real word with a headline or caption of the story: a machete is not an arrow story,
 * a McDonald's is not a Macaulay Culkin story. Feed text is not enough: it mentions too much.
 */
function sharesWord(photo: Photo, story: Story): boolean {
  const headlines = [story.writeup?.summary?.headline ?? "", ...story.items.map((i) => `${i.title} ${i.caption ?? ""}`)].join(" ");
  const have = new Set(headlines.toLowerCase().split(/[^\p{L}\p{N}]+/u));
  return `${photo.subject} ${photo.title ?? ""}`
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .some((w) => w.length >= 4 && !/^\d+$/.test(w) && !PLAIN.has(w) && (have.has(w) || have.has(`${w}s`) || (w.endsWith("s") && have.has(w.slice(0, -1)))));
}

function accept(photo: Photo, story: Story, text: string, legal: boolean, counts: PhotoCounts, lose: (reason: string) => void): boolean {
  const reason = !longEnoughToShow(photo)
    ? "too small"
    : !realPhoto(photo)
      ? "not a camera photo (PNG or odd shape)"
      : !photo.entity && !sharesWord(photo, story)
        ? "title shares no headline word"
        : showsOther(photo, text)
          ? "shows a person"
          : legal && showsPerson(photo)
            ? "a person, and the story is a legal risk"
            : shotElsewhere(photo, story)
              ? "shot somewhere else"
              : null;
  if (!reason) return true;
  if (reason === "shot somewhere else") counts.elsewhere++;
  lose(`photo: ${reason}`);
  return false;
}

async function morePhotos(hint: string, legal: boolean, cache: ImageCache, budget: SearchBudget): Promise<Photo[]> {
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

/** A medical row's files in the order a death story tries them: its own region's first (a WA crash, a WA ambulance). */
export function medicalOrder(story: Story, row: { files: string[]; region?: Record<string, string[]> }): string[] {
  const own = row.region?.[policeOf(story) ?? ""] ?? [];
  return [...storyOrder(story.id, own, (f) => f), ...storyOrder(story.id, row.files.filter((f) => !own.includes(f)), (f) => f)];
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
  for (const row of medicalRows(story)) {
    const found = await findFiles(new Map(row.files.map((file) => [file, row.caption])), cache);
    for (const file of medicalOrder(story, row)) {
      const photo = found.get(file);
      if (photo && !used.has(fileKey(photo.src)) && !isRejected(lib, "*", photo.src)) return { photo, kind: "medical", subject: row.caption };
    }
  }
  return null;
}
