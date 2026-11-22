import { readFile } from "node:fs/promises";
import type { StorySummary } from "../ai/schema.js";
import { countriesIn, type Cluster } from "./cluster.js";
import { saveState } from "./state-file.js";

/**
 * Owner: stories must never be mixed. Grouping sometimes joins unrelated reports ("5 takeaways from Trump's news
 * conference" with "The key takeaways from the AFL Draft"); the writer then says so ("Reports cover unrelated events").
 * Such a write-up is never shown, and its reports are kept apart for as long as story IDs are remembered, so from the
 * next edition each is its own story.
 */
const KEEP_DAYS = 4;
// "separate stabbing incidents", "two separate attacks": up to two words may sit between.
const MIXED = /\b(unrelated|not related|no connection|(separate|different|distinct) (\w+ ){0,2}(stories|events|reports|incidents|matters|issues|attacks|stabbings|shootings|crashes|cases))\b/i;
/** "… in Melbourne and West Yorkshire": two places in different countries in one headline. */
const IN_TWO_PLACES = /\bin ((?:\p{Lu}[\p{L}'’-]*\s?){1,3}) and ((?:\p{Lu}[\p{L}'’-]*\s?){1,3})/u;

function inTwoCountries(headline: string): boolean {
  const m = headline.match(IN_TWO_PLACES);
  if (!m) return false;
  const a = countriesIn(m[1]!.trim());
  const b = countriesIn(m[2]!.trim());
  return a.size > 0 && b.size > 0 && ![...a].some((x) => b.has(x));
}

interface State {
  /** "keyA keyB" (sorted report keys) → when the pair was last seen together. */
  pairs: Record<string, string>;
}

export interface Apart {
  file: string;
  state: State;
}

/** A report that is itself a round-up: "One dead, two injured in separate stabbings", "three stabbings in seven hours". */
const ROUND_UP = /\b(separate|different|distinct|two|three|four|five|six|[2-9]) (\w+ ){0,2}(stabbings|shootings|crashes|attacks|incidents|fires|robberies)\b/i;

/**
 * The writer says the reports are about different things. Not when a report's own headline is a round-up of several
 * incidents: the writer is describing it (22 Nov 2026: three Melbourne stabbings in one day, which outlets reported
 * together, were scattered into single reports). Two countries in the writer's headline still say mixed.
 */
export function saysMixed(summary: StorySummary, titles: string[] = []): boolean {
  if (inTwoCountries(summary.headline)) return true;
  if (titles.some((t) => ROUND_UP.test(t))) return false;
  return MIXED.test(summary.headline) || summary.summary.slice(0, 2).some((c) => MIXED.test(c.text));
}

export async function loadApart(file: string, now: Date): Promise<Apart> {
  let state: State = { pairs: {} };
  try {
    const saved = JSON.parse(await readFile(file, "utf8")) as State;
    if (saved && typeof saved.pairs === "object") state = saved;
  } catch {
    // first run
  }
  for (const [pair, at] of Object.entries(state.pairs)) if (now.getTime() - Date.parse(at) > KEEP_DAYS * 86_400_000) delete state.pairs[pair];
  return { file, state };
}

const pairKey = (a: string, b: string) => (a < b ? `${a} ${b}` : `${b} ${a}`);

/** Keeps every report of a mixed story apart from the others. */
export function keepApart(apart: Apart, keys: string[], now: Date): void {
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) apart.state.pairs[pairKey(keys[i]!, keys[j]!)] = now.toISOString();
}

/**
 * Splits each cluster so no two reports kept apart share one: each report joins the first part it may join. The same
 * headline from two outlets is one syndicated article and is never kept apart.
 */
export function splitApart(clusters: Cluster[], apart: Apart): { clusters: Cluster[]; split: number } {
  const pairs = apart.state.pairs;
  if (!Object.keys(pairs).length) return { clusters, split: 0 };
  let split = 0;
  const out: Cluster[] = [];
  for (const cluster of clusters) {
    const parts: Cluster["items"][] = [];
    for (const item of [...cluster.items].sort((a, b) => a.published.getTime() - b.published.getTime())) {
      const part = parts.find((p) => p.every((other) => other.title.trim().toLowerCase() === item.title.trim().toLowerCase() || !pairs[pairKey(item.key, other.key)]));
      if (part) part.push(item);
      else parts.push([item]);
    }
    if (parts.length > 1) split++;
    for (const items of parts) {
      const times = items.map((i) => i.published.getTime());
      out.push({ ...cluster, items, first: new Date(Math.min(...times)), last: new Date(Math.max(...times)) });
    }
  }
  return { clusters: out, split };
}

export async function saveApart(apart: Apart): Promise<void> {
  await saveState(apart.file, apart.state);
}
