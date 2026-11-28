import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const LEANS = ["left", "centre-left", "centre", "centre-right", "right"] as const;
/**
 * `community`: local/suburban/regional papers, student papers, community radio. Unrated (lean null allowed anywhere);
 *   shown in the coverage bar as a separate "local / unrated" segment.
 * `official`: government, police, university newsrooms. Lean must be null; never counted in the coverage bar.
 */
export const CONTENT_TYPES = ["news", "analysis", "opinion", "feel-good", "community", "official"] as const;
/** Content types that may have no lean in any section. */
export const UNRATED_CONTENT_TYPES: readonly (typeof CONTENT_TYPES)[number][] = ["community", "official"];
export const PAYWALLS = ["free", "partial", "paywalled"] as const;
export const RATING_REGIONS = ["AU", "US", "UK"] as const;
export const FEED_VIA = ["direct"] as const;
/** Media Bias/Fact Check's factual-reporting rating; `not-rated` when MBFC has no page for the outlet or its parent. */
export const FACTUAL_RATINGS = ["very-high", "high", "mostly-factual", "mixed", "low", "very-low", "not-rated"] as const;
/** Ratings that put a note beside the source on story pages, for every source alike, whatever its lean (step 0.11). */
const NOTED_RATINGS: readonly string[] = ["mixed", "low", "very-low"];
export const SECTIONS = [
  "local-wa",
  "local-nsw",
  "local-vic",
  "local-qld",
  "local-sa",
  "local-tas",
  "local-act",
  "local-nt",
  "australia",
  "new-zealand",
  "world",
  "politics",
  "mining",
  "sport",
  "science-tech",
  "tech",
  "gaming",
  "entertainment",
  "feel-good",
] as const;
/**
 * Sections where a source may have no political lean (it is then left out of the coverage bar). Mining's trade press
 * (Mining Weekly, International Mining) has no rating; its stories' politics come through the general outlets.
 */
export const NON_POLITICAL_SECTIONS: readonly Section[] = ["sport", "mining", "science-tech", "tech", "gaming", "entertainment", "feel-good"];

export type Lean = (typeof LEANS)[number];
export type BarLean = "left" | "centre" | "right";
export type Section = (typeof SECTIONS)[number];
export type LocalSection = Extract<Section, `local-${string}`>;
/** Each state's and territory's local news; the front page shows the reader's one (Local WA without scripts). */
export const LOCAL_SECTIONS = SECTIONS.filter((s): s is LocalSection => s.startsWith("local-"));
export function isLocal(section: Section): section is LocalSection {
  return section.startsWith("local-");
}

export interface Feed {
  url: string;
  sections: Section[];
  via: (typeof FEED_VIA)[number];
  /** The outlet's homepage or "top stories" list, in its own order: a story high in it is one the outlet is leading with. */
  top?: boolean;
}

export interface Source {
  id: string;
  name: string;
  homepage: string;
  lean: Lean | null;
  content_type: (typeof CONTENT_TYPES)[number];
  owner_group: string;
  paywall: (typeof PAYWALLS)[number];
  region_of_rating: (typeof RATING_REGIONS)[number];
  enabled: boolean;
  /** Whether article text beyond the feed's title + description may be fetched and processed (step 0.5). */
  full_text_allowed: boolean;
  /** Whether this source's titles/descriptions may be sent to AI models (embeddings, summaries). False = headline + link only. */
  ai_input_allowed: boolean;
  feeds: Feed[];
  /** A major Australian outlet: how many of these cover a story decides the top stories (agenda-setting, not lean). */
  agenda?: boolean;
  /** Hours without a new item before a feed counts as stale; for outlets that publish weekly. Default 48. */
  stale_hours?: number;
  /** Required for every enabled source with a lean. Mixed or lower shows a note on story pages (`reliabilityNote`). */
  factual?: (typeof FACTUAL_RATINGS)[number];
  /** The MBFC page the rating came from; for an edition MBFC doesn't rate separately, its parent outlet's page. */
  factual_url?: string;
  /** The outlet's terms or licence page; required when full_text_allowed is true. */
  terms_url?: string;
  /** Why full text is allowed, e.g. "CC BY 4.0" or "terms read 7 Nov 2026: no scraping or AI clause". */
  full_text_basis?: string;
  notes?: string;
}

export interface SourcesConfig {
  version: number;
  checked: string;
  sources: Source[];
}

export const SOURCES_PATH = new URL("../../config/sources.json", import.meta.url);

export function toBarLean(lean: Lean): BarLean {
  if (lean === "left" || lean === "centre-left") return "left";
  if (lean === "right" || lean === "centre-right") return "right";
  return "centre";
}

export function reliabilityNote(source: Source): string | null {
  if (!source.factual || !NOTED_RATINGS.includes(source.factual)) return null;
  const rating = source.factual.replace("-", " ");
  return `${rating.charAt(0).toUpperCase()}${rating.slice(1)} factual reporting (Media Bias/Fact Check)`;
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

function isHttpsUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** Returns a list of human-readable problems; an empty list means the config is valid. */
export function validateSources(config: unknown): string[] {
  const problems: string[] = [];
  const cfg = config as Partial<SourcesConfig> | null;
  if (!cfg || typeof cfg !== "object" || !Array.isArray(cfg.sources)) {
    return ["config must be an object with a `sources` array"];
  }

  const ids = new Set<string>();
  const urls = new Set<string>();
  cfg.sources.forEach((s, i) => {
    const at = `sources[${i}]${s?.id ? ` (${s.id})` : ""}`;
    if (!s || typeof s !== "object") return problems.push(`${at}: not an object`);
    if (typeof s.id !== "string" || !/^[a-z0-9-]+$/.test(s.id)) problems.push(`${at}: id must be lowercase-kebab`);
    else if (ids.has(s.id)) problems.push(`${at}: duplicate id`);
    else ids.add(s.id);
    if (typeof s.name !== "string" || !s.name) problems.push(`${at}: name missing`);
    if (!isHttpsUrl(s.homepage)) problems.push(`${at}: homepage must be an https URL`);
    if (!isOneOf(CONTENT_TYPES, s.content_type)) problems.push(`${at}: content_type must be one of ${CONTENT_TYPES.join(", ")}`);
    if (s.content_type === "official" && s.lean !== null) {
      problems.push(`${at}: official sources must have lean null`);
    } else if (s.lean === null && !UNRATED_CONTENT_TYPES.includes(s.content_type)) {
      const political = (s.feeds ?? []).flatMap((f) => f?.sections ?? []).filter((x) => !NON_POLITICAL_SECTIONS.includes(x));
      if (political.length > 0) problems.push(`${at}: lean is required for sources in ${[...new Set(political)].join(", ")}`);
    } else if (s.lean !== null && !isOneOf(LEANS, s.lean)) {
      problems.push(`${at}: lean must be one of ${LEANS.join(", ")} or null`);
    }
    if (typeof s.owner_group !== "string" || !s.owner_group) problems.push(`${at}: owner_group missing`);
    if (!isOneOf(PAYWALLS, s.paywall)) problems.push(`${at}: paywall must be one of ${PAYWALLS.join(", ")}`);
    if (!isOneOf(RATING_REGIONS, s.region_of_rating)) problems.push(`${at}: region_of_rating must be one of ${RATING_REGIONS.join(", ")}`);
    if (typeof s.enabled !== "boolean") problems.push(`${at}: enabled must be true or false`);
    if (typeof s.full_text_allowed !== "boolean") problems.push(`${at}: full_text_allowed must be true or false`);
    if (typeof s.ai_input_allowed !== "boolean") problems.push(`${at}: ai_input_allowed must be true or false`);
    if (s.full_text_allowed && !s.ai_input_allowed) problems.push(`${at}: full_text_allowed requires ai_input_allowed`);
    if (s.terms_url !== undefined && !isHttpsUrl(s.terms_url)) problems.push(`${at}: terms_url must be an https URL`);
    if (s.full_text_basis !== undefined && (typeof s.full_text_basis !== "string" || !s.full_text_basis.trim())) problems.push(`${at}: full_text_basis must be non-empty text`);
    if (s.full_text_allowed && (s.terms_url === undefined || s.full_text_basis === undefined)) problems.push(`${at}: full_text_allowed requires terms_url and full_text_basis`);
    if ("reliability_note" in s) problems.push(`${at}: reliability_note is no longer used; set factual (the note follows from it)`);
    if (s.factual !== undefined && !isOneOf(FACTUAL_RATINGS, s.factual)) problems.push(`${at}: factual must be one of ${FACTUAL_RATINGS.join(", ")}`);
    else if (s.enabled && s.lean !== null && s.factual === undefined) problems.push(`${at}: factual is required for sources with a lean (Media Bias/Fact Check rating, or not-rated)`);
    if (s.factual !== undefined && s.factual !== "not-rated" && !(isHttpsUrl(s.factual_url) && s.factual_url!.startsWith("https://mediabiasfactcheck.com/"))) problems.push(`${at}: factual_url must be the Media Bias/Fact Check page`);
    if (s.agenda !== undefined && typeof s.agenda !== "boolean") problems.push(`${at}: agenda must be true or false`);
    if (s.stale_hours !== undefined && !(Number.isInteger(s.stale_hours) && s.stale_hours > 0)) problems.push(`${at}: stale_hours must be a positive whole number`);
    if (!Array.isArray(s.feeds)) return problems.push(`${at}: feeds must be an array`);
    if (s.enabled && s.feeds.length === 0) problems.push(`${at}: enabled source has no feeds (set enabled to false and note why)`);
    s.feeds.forEach((f, j) => {
      const fat = `${at}.feeds[${j}]`;
      if (!isHttpsUrl(f?.url)) problems.push(`${fat}: url must be an https URL`);
      else if (urls.has(f.url)) problems.push(`${fat}: duplicate url`);
      else urls.add(f.url);
      if (!isOneOf(FEED_VIA, f?.via)) problems.push(`${fat}: via must be one of ${FEED_VIA.join(", ")}`);
      if (f?.top !== undefined && typeof f.top !== "boolean") problems.push(`${fat}: top must be true or false`);
      if (!Array.isArray(f?.sections) || f.sections.length === 0 || !f.sections.every((x) => isOneOf(SECTIONS, x))) {
        problems.push(`${fat}: sections must be a non-empty list of ${SECTIONS.join(", ")}`);
      }
    });
    return undefined;
  });
  return problems;
}

export async function loadSources(path: URL = SOURCES_PATH): Promise<SourcesConfig> {
  const config: unknown = JSON.parse(await readFile(path, "utf8"));
  const problems = validateSources(config);
  if (problems.length > 0) {
    throw new Error(`Invalid ${fileURLToPath(path)}:\n  - ${problems.join("\n  - ")}`);
  }
  return config as SourcesConfig;
}
