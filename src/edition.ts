import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { geminiUsage, type ModelUsage } from "./ai/gemini.js";
import { summarisable, summariseStories, type StoryWriteup } from "./ai/summarise.js";
import { isLocal, loadSources, type Source } from "./config/sources.js";
import { mergePictureWork, SHARD_FILES, traceSummary, type PictureShard } from "./images/merge.js";
import { PICTURE_MODEL } from "./images/ollama.js";
import { selectPhotos, type PictureOptions } from "./images/select.js";
import { keepApart, loadApart, saveApart, splitApart } from "./lib/apart.js";
import { applyBlocklist, loadBlocklist } from "./lib/blocklist.js";
import { groupReports } from "./lib/embed-merge.js";
import { loadFacts } from "./lib/facts.js";
import { fetchAllFeeds, type FeedSnapshot } from "./lib/fetch-feeds.js";
import { readHandoff, rebuildStories, writeHandoff, type Handoff } from "./lib/handoff.js";
import { recordEdition } from "./lib/history.js";
import { keepStoryIds } from "./lib/identity.js";
import { normalise, type Item } from "./lib/normalise.js";
import { loadQuiz } from "./lib/quiz.js";
import { loadWeather } from "./lib/weather.js";
import { buildStories, fileByTitle, frontPage, frontStories, sectionCards, shownStories, type Story } from "./lib/stories.js";
import { saveState } from "./lib/state-file.js";
import { generateSite } from "./site/generate.js";
import { copyHostedPhotos, hostPhotos } from "./site/host-photos.js";
import { useHostedPhotos } from "./site/render.js";
import { reviewList } from "./site/review.js";

/**
 * One edition: fetch every feed, group reports into stories, write the static site to dist/.
 * EDITION_SNAPSHOT=path/to/snapshot.json.gz builds from a saved snapshot instead of fetching (offline testing).
 *
 * The hourly workflow runs it in three stages on separate machines (EDITION_STAGE), so pictures, the slow part, can be
 * chosen on several machines at once: `stories` (feeds, grouping, summaries; writes the handoff file), `pictures`
 * (one share of the stories each, PICTURE_SHARD="index/count") and `publish` (merges the pictures, writes the site).
 * Without EDITION_STAGE everything runs here, one after the other.
 */
const STAGE = process.env.EDITION_STAGE ?? "all";
const HANDOFF = resolve(process.env.HANDOFF ?? "handoff/edition.json.gz");
const PICTURE_WORK = resolve(process.env.PICTURE_WORK ?? "pictures");
const paths = {
  images: resolve(process.env.IMAGE_CACHE ?? ".cache/images.json"),
  library: resolve(process.env.PHOTO_LIBRARY ?? ".cache/photo-library.json"),
  flags: resolve(process.env.PHOTO_FLAGS ?? "flags/photo-flags.json"),
};
const summariesOn = process.env.SUMMARIES === "on";
const writable = (s: Story) => !summariesOn || summarisable(s) !== null;

/** Requests per model from two machines' runs, added up. */
function addUsage(a: Record<string, ModelUsage>, b: Record<string, ModelUsage>): Record<string, ModelUsage> {
  const sum: Record<string, ModelUsage> = structuredClone(a);
  for (const [model, use] of Object.entries(b)) {
    const into = (sum[model] ??= { free: 0, paid: 0 });
    into.free += use.free;
    into.paid += use.paid;
    if (use.freeUsedUp) into.freeUsedUp = true;
    if (use.paidTokens) into.paidTokens = [(into.paidTokens?.[0] ?? 0) + use.paidTokens[0], (into.paidTokens?.[1] ?? 0) + use.paidTokens[1]];
  }
  return sum;
}

/** Feeds, grouping, story IDs and summaries. */
async function buildEdition(sources: Source[], started: number): Promise<{ now: Date; items: Item[]; stories: Story[]; writeups: Map<string, StoryWriteup> | null; meta: Handoff["meta"] }> {
  const bySource = new Map(sources.map((s) => [s.id, s]));
  let feeds: FeedSnapshot[];
  let now: Date;
  const snapshotPath = process.env.EDITION_SNAPSHOT;
  if (snapshotPath) {
    const snapshot = JSON.parse(gunzipSync(await readFile(snapshotPath)).toString("utf8")) as { taken_at: string; feeds: FeedSnapshot[] };
    feeds = snapshot.feeds;
    now = new Date(snapshot.taken_at);
  } else {
    now = new Date();
    feeds = await fetchAllFeeds(sources);
  }
  const fedAt = Date.now();
  const failed = feeds.filter((f) => !f.ok);
  const items = applyBlocklist(normalise(feeds, bySource, now), await loadBlocklist());
  const grouped = await groupReports(items);
  const apart = await loadApart(resolve(process.env.APART_STATE ?? ".cache/apart.json"), now);
  const separated = splitApart(grouped.clusters, apart);
  if (separated.split) grouped.note += `; ${separated.split} mixed stories split`;
  const stories = buildStories(separated.clusters, now);
  await keepStoryIds(stories, resolve(process.env.STORY_IDS ?? ".cache/stories.json"), now);
  const multi = stories.filter((s) => s.independent >= 2);
  let writeups: Map<string, StoryWriteup> | null = null;
  let summaryNote = "summaries off";
  let summaries: Handoff["meta"]["summaries"];
  if (summariesOn) {
    // The top stories and each section's first writable stories fill the front page's written slots. The other
    // states' local blocks only show what is written anyway: no extra single-outlet or paid writing for them.
    const front = frontPage(stories, now, writable);
    const slots = [...front.bySection]
      .filter(([sec]) => !isLocal(sec) || sec === "local-wa")
      .flatMap(([, list]) => sectionCards(list, front.top, (s) => summarisable(s) !== null));
    const important = new Set([...front.top, ...slots].map((s) => s.id));
    const result = await summariseStories(shownStories(stories), important, resolve(process.env.SUMMARY_STATE ?? ".cache/summaries.json"), now);
    writeups = result.writeups;
    for (const keys of result.mixed) keepApart(apart, keys, now);
    if (result.mixed.length) console.log(`The writer found ${result.mixed.length} mixed stories; their reports are kept apart from the next edition.`);
    await saveApart(apart);
    const c = result.counts;
    for (const story of stories) {
      story.writeup = writeups.get(story.id);
      // The written headline is the title on the card. A rates title is Business even when the outlet headline was not.
      fileByTitle(story);
    }
    const multiWritten = multi.filter((s) => writeups!.has(s.id)).length;
    summaryNote = `summaries for ${multiWritten}/${multi.length} multi-source + ${writeups.size - multiWritten} single-outlet (new ${c.written}: free ${c.free}, paid ${c.paid}, from full articles ${c.fromArticles}; kept ${c.kept}; failed checks ${c.failed}; waiting ${c.waiting}${c.waiting ? `, longest ${c.oldestWaitHours.toFixed(1)} h` : ""}; paid A$${c.paidAud.toFixed(3)} this run, A$${c.dayAud.toFixed(2)} today)`;
    summaries = { multiWritten, single: writeups.size - multiWritten, written: c.written, free: c.free, paid: c.paid, fromArticles: c.fromArticles, failed: c.failed, paidAud: c.paidAud, dayAud: c.dayAud, waiting: c.waiting, oldestWaitHours: c.oldestWaitHours };
  }
  if (multi.length < 10) throw new Error(`Only ${multi.length} multi-source stories; not publishing a thin edition.`);
  const meta: Handoff["meta"] = {
    feeds: { ok: feeds.length - failed.length, total: feeds.length, failed: failed.map((f) => `${f.source} (${f.problem})`) },
    grouping: grouped.note,
    summaryNote,
    summaries,
    stageMs: { feeds: fedAt - started, summaries: Date.now() - fedAt },
  };
  return { now, items, stories, writeups, meta };
}

/** Pictures (or the merged pictures of several machines), then the site, the review list and this edition's numbers. */
async function publish(sources: Source[], now: Date, itemCount: number, stories: Story[], meta: Handoff["meta"], picturesFrom: number, options: PictureOptions, shards: PictureShard[]): Promise<void> {
  const extras = Promise.all([loadFacts(now), loadWeather(), loadQuiz(resolve(process.env.QUIZ_STATE ?? ".cache/quiz.json"), now)]);
  const onFront = frontStories(stories, now, writable);
  const run = await selectPhotos(shownStories(stories), paths.images, paths.library, paths.flags, now, { ...options, onFront });
  for (const story of stories) story.photo = run.photos.get(story.id);
  const photosAt = Date.now();
  const outDir = resolve(process.env.EDITION_OUT ?? "dist");
  const [facts, weather, quiz] = await extras;
  const front = frontPage(stories, now, writable);
  // Front-page photos first: the time allowed may not reach them all, and the rest are fetched next edition.
  const hosted = await hostPhotos([...new Set([...onFront, ...stories])], now);
  useHostedPhotos(hosted);
  const files = await generateSite(pathToFileURL(`${outDir}/`), stories, front, sources, now, { facts, weather, quiz });
  await copyHostedPhotos(hosted, outDir);
  await writeFile(resolve(outDir, "review.json"), `${JSON.stringify(reviewList(onFront, shownStories(stories), now))}\n`);

  const multi = stories.filter((s) => s.independent >= 2);
  const counts = { ...run.counts, elsewhere: run.counts.elsewhere + shards.reduce((n, s) => n + s.counts.elsewhere, 0) };
  const calls = shards.reduce((n, s) => n + s.model.calls, 0);
  if (shards.length) console.log(`Picture model ${PICTURE_MODEL} on ${shards.length} machines: ${calls} calls, ${calls ? (shards.reduce((n, s) => n + s.model.ms, 0) / calls / 1000).toFixed(1) : "0"} s each. Stories: ${traceSummary(shards) || "no reasons recorded"}.`);
  const done = Date.now();
  const ms = meta.stageMs.feeds + meta.stageMs.summaries + (done - picturesFrom);
  console.log(`Edition ${now.toISOString()}: ${meta.feeds.ok}/${meta.feeds.total} feeds OK, ${itemCount} items, ${stories.length} stories (${multi.length} multi-source), ${meta.grouping}, photos for ${run.photos.size} (subject or place ${counts.event}, medical ${counts.broad}, police stand-in ${counts.standIn}, logo ${counts.logo}, related ${counts.related}, refused as elsewhere ${counts.elsewhere}; ${multi.filter((s) => s.photo).length}/${multi.length} multi-source), ${meta.summaryNote}, ${files} files in ${ms} ms.`);
  await recordEdition(resolve(process.env.HISTORY ?? ".cache/history.json"), {
    at: now.toISOString(),
    ms,
    stageMs: { ...meta.stageMs, photos: photosAt - picturesFrom, site: done - photosAt },
    feeds: meta.feeds,
    items: itemCount,
    stories: stories.length,
    multi: multi.length,
    photos: { total: run.photos.size, ...counts, multiWithPhoto: multi.filter((s) => s.photo).length },
    summaries: meta.summaries,
    ai: addUsage(meta.ai ?? {}, geminiUsage),
    files,
  });
  if (meta.feeds.failed.length > 0) console.log(`Failed feeds: ${meta.feeds.failed.join(", ")}`);
}

async function main(): Promise<void> {
  const started = Date.now();
  const config = await loadSources();

  if (STAGE === "pictures" || STAGE === "publish") {
    const handoff = await readHandoff(HANDOFF);
    const { now, items, stories } = rebuildStories(handoff, new Map(config.sources.map((s) => [s.id, s])));
    if (STAGE === "pictures") {
      const [index, count] = (process.env.PICTURE_SHARD ?? "0/1").split("/").map(Number) as [number, number];
      // This machine works on copies; the publish job folds every machine's copies back in.
      const out = join(PICTURE_WORK, `shard-${index}`);
      await mkdir(out, { recursive: true });
      for (const [from, to] of [[paths.images, SHARD_FILES.cache], [paths.library, SHARD_FILES.library]] as const) await copyFile(from, join(out, to)).catch(() => undefined);
      paths.images = join(out, SHARD_FILES.cache);
      paths.library = join(out, SHARD_FILES.library);
      const run = await selectPhotos(shownStories(stories), paths.images, paths.library, paths.flags, now, { onFront: frontStories(stories, now, writable), shard: { index, count }, minutes: Number(process.env.PICTURE_MINUTES) || undefined });
      await saveState(join(out, SHARD_FILES.result), { owned: run.owned, counts: run.counts, model: run.model, trace: run.trace } satisfies PictureShard);
      return;
    }
    const shards = await mergePictureWork(PICTURE_WORK, paths.images, paths.library, now);
    await publish(config.sources, now, items.length, stories, handoff.meta, Date.parse(handoff.written), { minutes: 0 }, shards);
    return;
  }

  const built = await buildEdition(config.sources, started);
  if (STAGE === "stories") {
    await writeHandoff(HANDOFF, built.now, built.items, built.stories, built.writeups, { ...built.meta, ai: structuredClone(geminiUsage) });
    return;
  }
  await publish(config.sources, built.now, built.items.length, built.stories, built.meta, Date.now(), {}, []);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
