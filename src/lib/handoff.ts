import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { StoryWriteup } from "../ai/summarise.js";
import type { Section, Source } from "../config/sources.js";
import type { EditionRecord } from "./history.js";
import type { Item } from "./normalise.js";
import { buildStories, type Story } from "./stories.js";

/**
 * What the stories job passes to the picture and publish jobs (edition.yml), so they rebuild exactly the same stories
 * without fetching, grouping or writing again: the reports, how they were grouped, each story's ID and its write-up.
 */
export interface Handoff {
  at: string;
  /** When this file was written, to time the picture jobs. */
  written: string;
  items: (Omit<Item, "source" | "published"> & { source: string; published: string })[];
  stories: { id: string; section: Section; keys: string[]; first: string; last: string }[];
  /** Null when summaries are off. */
  writeups: Record<string, StoryWriteup> | null;
  /** The numbers the edition log and history report, from the stages already done. */
  meta: {
    feeds: EditionRecord["feeds"];
    grouping: string;
    summaryNote: string;
    summaries: EditionRecord["summaries"];
    stageMs: { feeds: number; summaries: number };
    /** Gemini requests made by the stories job, when it ran on another machine. */
    ai?: EditionRecord["ai"];
  };
}

export async function writeHandoff(file: string, now: Date, items: Item[], stories: Story[], writeups: Map<string, StoryWriteup> | null, meta: Handoff["meta"]): Promise<void> {
  const data: Handoff = {
    at: now.toISOString(),
    written: new Date().toISOString(),
    items: items.map((item) => ({ ...item, source: item.source.id, published: item.published.toISOString() })),
    stories: stories.map((s) => ({ id: s.id, section: s.section, keys: s.items.map((i) => i.key), first: s.first.toISOString(), last: s.last.toISOString() })),
    writeups: writeups ? Object.fromEntries(writeups) : null,
    meta,
  };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, gzipSync(JSON.stringify(data)));
}

const signature = (keys: string[]) => [...keys].sort().join("\n");

export async function readHandoff(file: string): Promise<Handoff> {
  return JSON.parse(gunzipSync(await readFile(file)).toString("utf8")) as Handoff;
}

/** The stories as the stories job left them: same reports, same groups, same IDs, write-ups and sections. */
export function rebuildStories(handoff: Handoff, sources: Map<string, Source>): { now: Date; items: Item[]; stories: Story[] } {
  const now = new Date(handoff.at);
  const items: Item[] = handoff.items.map((row) => {
    const source = sources.get(row.source);
    if (!source) throw new Error(`Handoff names an unknown source: ${row.source}`);
    return { ...row, source, published: new Date(row.published) };
  });
  const byKey = new Map(items.map((item) => [item.key, item]));
  const saved = new Map(handoff.stories.map((s) => [signature(s.keys), s]));
  const clusters = handoff.stories.map((s) => ({ items: s.keys.map((key) => byKey.get(key)!), first: new Date(s.first), last: new Date(s.last) }));
  const stories = buildStories(clusters, now);
  for (const story of stories) {
    const row = saved.get(signature(story.items.map((i) => i.key)));
    if (!row) throw new Error(`Handoff story not found again: ${story.headline.title}`);
    story.id = row.id;
    story.section = row.section;
    if (handoff.writeups) story.writeup = handoff.writeups[row.id];
  }
  return { now, items, stories };
}
