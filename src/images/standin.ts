import { createHash } from "node:crypto";
import { USER_AGENT } from "../lib/http.js";
import { countriesIn, regionsIn } from "../lib/cluster.js";
import type { Story } from "../lib/stories.js";
import type { ImageCache } from "./cache.js";
import { photoScores } from "./clip.js";
import { violentDeath } from "./death.js";
import { findFiles, type Photo } from "./wikimedia.js";

/**
 * A vague photo for a crime story that found nothing better (owner, 21 Nov 2026: a severe crime gets the place, a
 * court or that state's police vehicle, never a person, a victim or the scene). The police vehicles of the story's
 * own state or New Zealand, from their Wikimedia Commons category; each story takes its own file, the same one every
 * edition.
 */
const POLICE: Record<string, { category: string; subject: string }> = {
  WA: { category: "Vehicles of the Western Australia Police", subject: "Western Australia Police vehicle" },
  NSW: { category: "Vehicles of the New South Wales Police Force", subject: "NSW Police vehicle" },
  VIC: { category: "Vehicles of the Victoria Police", subject: "Victoria Police vehicle" },
  QLD: { category: "Vehicles of the Queensland Police", subject: "Queensland Police vehicle" },
  SA: { category: "Vehicles of the South Australia Police", subject: "South Australia Police vehicle" },
  TAS: { category: "Vehicles of the Tasmanian Police", subject: "Tasmania Police vehicle" },
  NT: { category: "Vehicles of the Northern Territory Police", subject: "Northern Territory Police vehicle" },
  ACT: { category: "Vehicles of ACT Policing", subject: "ACT Policing vehicle" },
  NZ: { category: "Police automobiles in New Zealand", subject: "New Zealand Police car" },
};
const NZ_REGIONS = new Set(["Auckland", "Wellington", "Christchurch", "Otago", "Southland", "Bay of Plenty", "Northland"]);
const CRIME = /\b(police|stab(bed|bing|bings)?|shoot(ing|ings)?(?!\s+down?\b)|shot(?!\s+down?\b)|murder(ed|s)?|manslaughter|assault(ed)?|burglar(y|ies)|robber(y|ies)|arrest(ed|s)?|charged|crime|criminal|drugs?|cartel|traffick(ing|ed)|siege|manhunt|crash(es)?|collision|ram-raid|carjack(ing|ed))\b/i;
const FILES_LISTED = 200;
const TIMEOUT_MS = 20_000;
/**
 * The categories also hold boats and parade floats. A file is used only when CLIP (`clip.ts`) sees a police car in it,
 * clearly more than any of the look-alikes. Measured 21 Nov: police cars 0.27–0.32 with a lead of 0.06 or more; a
 * police boat 0.24; a tinselled pageant car 0.277, only 0.018 ahead of "a street parade".
 */
const POLICE_CAR = "a photo of a police car";
const LOOKALIKES = ["a street parade with a crowd of people", "a protest march", "a boat on the water", "a helicopter or aircraft", "a motorcycle"];
const POLICE_LOOK = 0.26;
const POLICE_LEAD = 0.04;

/** A crime, court or road-death story. Words only, so stories from outlets that bar AI use can be read too. */
/**
 * The legal-risk check also reads summaries and flags album reviews ("raunchy") and medical trials; for pictures a
 * legal story is a crime story only when a headline names a court or a crime.
 */
const COURT_TITLE = /\b(court|tribunal|judge|jury|accused|alleged(ly)?|guilty|convicted|sentenced|jailed|prison|bail|inquest|coroner|custody|(?<!(clinical|human|drug|medical|vaccine|field) )trial)\b/i;

const COURT_TITLE_NOT_TRIAL = new RegExp(COURT_TITLE.source.replace(/\|\(\?<!.*\) \)trial/, ""), "i");
/**
 * "Farmer hopes MND trial could give her more time": a trial of a treatment, said in any report's headline or
 * description ("…a clinical trial aimed at halting the disease"), is not a court trial.
 */
const MEDICAL_TRIAL =
  /\b(clinical|medical|drug|vaccine|human|field|treatment|therapy|therapies|cancer|dementia|disease|MND|motor neurone|Parkinson's|Alzheimer's|diabetes|stroke)\b[^.]{0,40}\btrials?\b|\btrials?\b[^.]{0,30}\b(of|for) (a |an |the |new )?(drug|treatment|vaccine|therapy|medicine)/i;

export function medicalTrial(story: Story): boolean {
  return story.items.some((i) => MEDICAL_TRIAL.test(i.title) || MEDICAL_TRIAL.test(i.summary.slice(0, 400)));
}

/**
 * A crime word in a few of many headlines is a passing mention: "Police issue Grand Theft Auto VI warnings" and
 * "…might just crash the patriarchy" among a dozen headlines about the game's launch (22 Nov 2026). Syndicated copies
 * of one headline count once.
 */
const CRIME_SHARE = 1 / 3;
/** "Police fining more drivers for seatbelt offences", "WA Police issue warning to teens": police at work, no crime. */
const ENFORCEMENT = /\b(fin(e|es|ed|ing)|warn(s|ed|ing|ings)?|blitz|crackdown|campaign|recruit(s|ed|ing|ment)?|road safety|demerit points?|seat ?belts?|speeding)\b/i;

function namesCrime(title: string): boolean {
  if (!CRIME.test(title)) return false;
  return CRIME.test(title.replace(/\bpolice\b/gi, "")) || !ENFORCEMENT.test(title);
}

export function isCrimeStory(story: Story, legal: boolean): boolean {
  if (violentDeath(story)) return true;
  const court = medicalTrial(story) ? COURT_TITLE_NOT_TRIAL : COURT_TITLE;
  const titles = [...new Set(story.items.map((i) => i.title.trim().toLowerCase()))];
  const named = titles.filter((t) => namesCrime(t) || (legal && court.test(t))).length;
  return named > 0 && named >= titles.length * CRIME_SHARE;
}

const POLICE_SUBJECTS = new Set(Object.values(POLICE).map((p) => p.subject));

/** A police vehicle shown as a crime story's stand-in (`policePhotos`). */
export function isPoliceStandIn(photo: Photo): boolean {
  return photo.standIn === true && photo.related !== true && POLICE_SUBJECTS.has(photo.subject);
}

/**
 * The one police force the story is about: the only state or New Zealand its headlines name, else its local or New
 * Zealand section. None when the headlines name another country (a UK story filed in Local NSW) or two forces.
 */
export function policeOf(story: Story): string | null {
  const titles = story.items.map((i) => i.title);
  const countries = new Set(titles.flatMap((t) => [...countriesIn(t)]));
  if ([...countries].some((c) => c !== "Australia" && c !== "New Zealand")) return null;
  const named = new Set<string>();
  for (const title of titles) for (const region of regionsIn(title)) named.add(NZ_REGIONS.has(region) ? "NZ" : region);
  if (countries.has("New Zealand")) named.add("NZ");
  const forces = [...named].filter((r) => POLICE[r]);
  if (forces.length) return forces.length === 1 ? forces[0]! : null;
  const local = /^local-(\w+)$/.exec(story.section)?.[1];
  if (local) return local.toUpperCase();
  return story.section === "new-zealand" ? "NZ" : null;
}

async function categoryFiles(category: string, cache: ImageCache): Promise<string[]> {
  const key = `cat:${category}`;
  const known = cache.get<string[]>(key);
  if (known) return known;
  const params = new URLSearchParams({ action: "query", format: "json", formatversion: "2", list: "categorymembers", cmtitle: `Category:${category}`, cmtype: "file", cmlimit: String(FILES_LISTED) });
  try {
    const res = await fetch(`https://commons.wikimedia.org/w/api.php?${params}`, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Commons API ${res.status}`);
    const members = ((await res.json()).query?.categorymembers ?? []) as { title: string }[];
    const files = members.map((m) => m.title.replace(/^File:/, "")).filter((f) => /\.jpe?g$/i.test(f));
    cache.set(key, files);
    return files;
  } catch (err) {
    console.log(`Police photos for ${category} not listed (${err instanceof Error ? err.message : err}).`);
    return [];
  }
}

/** The photo plainly shows a police car (`POLICE_LOOK`). False when it cannot be scored. Kept a week per file. */
export async function looksLikePolice(photo: Photo, cache: ImageCache): Promise<boolean> {
  const key = `police:${photo.src}`;
  const known = cache.get<boolean>(key);
  if (known !== undefined) return known;
  const scores = await Promise.all([POLICE_CAR, ...LOOKALIKES].map((label) => photoScores(label, [photo.src])));
  if (scores.some((s) => s?.[0] == null)) return false;
  const [car, ...others] = scores.map((s) => s![0]!);
  const yes = car! >= POLICE_LOOK && others.every((o) => car! - o >= POLICE_LEAD);
  cache.set(key, yes);
  return yes;
}

/** The order a story tries the files in: fixed for that story, different from the next story's. */
export function storyOrder<T>(storyId: string, files: T[], name: (file: T) => string = String): T[] {
  const rank = new Map(files.map((f) => [f, createHash("sha1").update(`${storyId}|${name(f)}`).digest("hex")]));
  return [...files].sort((a, b) => (rank.get(a)! < rank.get(b)! ? -1 : 1));
}

/** The police vehicle photos a crime story may take, in its own fixed order; empty when its state is unclear. */
export async function policePhotos(story: Story, cache: ImageCache): Promise<Photo[]> {
  const force = policeOf(story);
  const police = force ? POLICE[force] : undefined;
  if (!police) return [];
  const files = storyOrder(story.id, await categoryFiles(police.category, cache));
  const found = await findFiles(new Map(files.map((f) => [f, police.subject])), cache);
  return files.flatMap((f) => {
    const photo = found.get(f);
    return photo ? [{ ...photo, subject: police.subject, standIn: true }] : [];
  });
}
