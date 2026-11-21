/**
 * How well the pictures are doing, story by story, for the owner to review before a picture change goes live.
 *
 *   npm run picture-check                        newest edition on GitHub: what it showed and why
 *   npm run picture-check -- --run <id>          a given edition run (its files are kept on GitHub for a day)
 *   npm run picture-check -- --dir <folder>      an edition already downloaded here
 *   npm run picture-check -- --replay            choose again with this computer's code, from an empty photo library
 *     --minutes <n>   the picture model's time (default 30)      --all   every shown story, not just the front page
 *     --twice         choose twice and count the stories whose pick changed (picks must be stable)
 *
 * Downloading uses the GitHub CLI (`gh`). A replay needs Ollama running here with the picture model; the Cloudflare
 * photo check runs only when CF_AI_TOKEN and CF_ACCOUNT_ID are set. Writes report.html beside the edition's files.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { summarisable } from "../ai/summarise.js";
import { loadSources } from "../config/sources.js";
import { readHandoff, rebuildStories } from "../lib/handoff.js";
import { frontStories, shownStories, type Story } from "../lib/stories.js";
import { emptyLibrary, openLibrary, saveLibrary, type PhotoLibrary } from "../images/library.js";
import type { PictureShard } from "../images/merge.js";
import { PICTURE_MODEL } from "../images/ollama.js";
import { selectPhotos, type PictureTrace } from "../images/select.js";
import type { Photo } from "../images/wikimedia.js";

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://127.0.0.1:11434";
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};

interface Outcome {
  story: Story;
  photo?: Photo;
  why: string;
}

function gh(...rest: string[]): string {
  return execFileSync("gh", rest, { encoding: "utf8" }).trim();
}

/** The edition's handoff and every picture machine's files, downloaded once into .cache/picture-check/<run>. */
async function editionFolder(): Promise<string> {
  const dir = option("dir");
  if (dir) return resolve(dir);
  const run = option("run") ?? gh("run", "list", "--workflow", "edition.yml", "--status", "success", "--limit", "1", "--json", "databaseId", "--jq", ".[0].databaseId");
  if (!run) throw new Error("No finished edition run found on GitHub.");
  const folder = resolve(".cache/picture-check", run);
  if (!existsSync(join(folder, "handoff", "edition.json.gz"))) {
    await mkdir(folder, { recursive: true });
    console.log(`Downloading edition run ${run}…`);
    gh("run", "download", run, "-D", folder, "-n", "handoff", "-p", "pictures-*");
  }
  return folder;
}

async function shardFolders(folder: string): Promise<string[]> {
  const out: string[] = [];
  for (const top of await readdir(folder, { withFileTypes: true })) {
    if (!top.isDirectory() || !top.name.startsWith("pictures")) continue;
    for (const inner of await readdir(join(folder, top.name), { withFileTypes: true })) {
      if (inner.isDirectory() && inner.name.startsWith("shard-")) out.push(join(folder, top.name, inner.name));
    }
  }
  return out;
}

/** What the edition showed: each machine's reasons, or for older runs, whether a photo was held. */
async function published(folder: string, stories: Story[]): Promise<Map<string, Outcome>> {
  const out = new Map<string, Outcome>();
  const byId = new Map(stories.map((s) => [s.id, s]));
  for (const shard of await shardFolders(folder)) {
    const result = JSON.parse(await readFile(join(shard, "result.json"), "utf8")) as PictureShard;
    const lib = await openLibrary(join(shard, "photo-library.json"));
    for (const id of result.owned) {
      const story = byId.get(id);
      if (!story) continue;
      const held = lib.holding[id];
      const why = result.trace?.why[id] ?? (held ? `kept or picked: "${held.subject}"` : "none: no reason recorded (older edition)");
      out.set(id, { story, photo: hasPhoto(why) ? held?.photo : undefined, why });
    }
  }
  return out;
}

/** Every reason the picture machines give for a photo they chose; a death story's medical photo is not held. */
function hasPhoto(why: string): boolean {
  return /^(kept|picked|named|death|stand-in|logo|related|kept or picked)\b/.test(why);
}

/** Every machine's search answers in one file, without "the model said none" waits, so a replay asks again. */
async function replayCache(folder: string, file: string): Promise<void> {
  let version = 0;
  const entries: Record<string, { checked: string }> = {};
  for (const shard of await shardFolders(folder)) {
    const saved = JSON.parse(await readFile(join(shard, "images.json"), "utf8")) as { version: number; entries: Record<string, { checked: string }> };
    version = saved.version;
    for (const [key, entry] of Object.entries(saved.entries)) {
      if (key.startsWith("nopick:")) continue;
      if (!entries[key] || entries[key]!.checked < entry.checked) entries[key] = entry;
    }
  }
  await writeFile(file, JSON.stringify({ version, entries }));
}

async function replay(folder: string, stories: Story[], homepage: Story[], now: Date, round: number): Promise<{ outcomes: Map<string, Outcome>; trace: PictureTrace }> {
  const work = join(folder, `replay-${round}`);
  await mkdir(work, { recursive: true });
  const cacheFile = join(work, "images.json");
  const libraryFile = join(work, "photo-library.json");
  await replayCache(folder, cacheFile);
  const lib: PhotoLibrary = emptyLibrary();
  await saveLibrary(libraryFile, lib);
  const chosen = flag("all") ? shownStories(stories) : homepage;
  const minutes = Number(option("minutes") ?? 30);
  console.log(`Replay ${round}: choosing for ${chosen.length} stories with ${PICTURE_MODEL}, up to ${minutes} minutes…`);
  const run = await selectPhotos(chosen, cacheFile, libraryFile, resolve("flags/photo-flags.json"), now, { onFront: homepage, minutes, detail: true });
  // Every photo weighed per story, with the story's headline, for scoring experiments.
  const seen = Object.entries(run.trace.seen ?? {}).map(([id, photos]) => ({ id, headline: chosen.find((s) => s.id === id)?.writeup?.summary?.headline, why: run.trace.why[id], photos }));
  await writeFile(join(work, "seen.json"), JSON.stringify(seen));
  delete run.trace.seen;
  const outcomes = new Map<string, Outcome>();
  for (const story of chosen) {
    outcomes.set(story.id, { story, photo: run.photos.get(story.id), why: run.trace.why[story.id] ?? "none: not reached in the time" });
  }
  return { outcomes, trace: run.trace };
}

function tally(values: string[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

function summary(label: string, homepage: Story[], outcomes: Map<string, Outcome>, lost: Record<string, number>): string[] {
  const rows = homepage.map((s) => outcomes.get(s.id)).filter((o): o is Outcome => Boolean(o));
  const withPhoto = rows.filter((o) => o.photo || hasPhoto(o.why)).length;
  const lines = [`${label}: ${withPhoto} of ${rows.length} front-page stories have a photo (${rows.length ? Math.round((100 * withPhoto) / rows.length) : 0}%).`];
  lines.push("Why, front page:");
  for (const [reason, n] of tally(rows.map((o) => o.why.replace(/"[^"]*"/g, "…").replace(/\d+/g, "n")))) lines.push(`  ${String(n).padStart(4)}  ${reason}`);
  const groups = fallbacks(homepage, outcomes);
  if (groups.length) {
    lines.push("Fallback photos and none, by pool or reason (headlines in the report):");
    for (const g of groups) lines.push(`  ${String(g.headlines.length).padStart(4)}  ${g.group}`);
  }
  if (Object.keys(lost).length) {
    lines.push("Where searches and photos were lost (all stories this run decided):");
    for (const [reason, n] of Object.entries(lost).sort((a, b) => b[1] - a[1])) lines.push(`  ${String(n).padStart(4)}  ${reason}`);
  }
  return lines;
}

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The front-page stories on a fallback photo (related, police vehicle, logo) or none, grouped by the pool or reason:
 * the weekly review reads which rule is weakest (a topic word missing, a pool with poor photos) rather than stories.
 */
function fallbacks(homepage: Story[], outcomes: Map<string, Outcome>): { group: string; headlines: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const story of homepage) {
    const o = outcomes.get(story.id);
    if (!o || !/^(related|stand-in|logo|none)\b/.test(o.why)) continue;
    const group = o.why.startsWith("none") ? o.why.replace(/\d+/g, "n") : o.why;
    groups.set(group, [...(groups.get(group) ?? []), story.writeup?.summary?.headline ?? story.headline.title]);
  }
  return [...groups].map(([group, headlines]) => ({ group, headlines })).sort((a, b) => b.headlines.length - a.headlines.length || a.group.localeCompare(b.group));
}

function fallbackHtml(groups: { group: string; headlines: string[] }[]): string {
  if (!groups.length) return "";
  const items = groups.map((g) => `<li><b>${escape(g.group)}</b> (${g.headlines.length})<ul>${g.headlines.map((h) => `<li>${escape(h)}</li>`).join("")}</ul></li>`);
  return `<h2>Fallback photos and none, by pool or reason</h2><p>Check that each story fits its pool. A wrong fit points to a rule: a missing or over-broad topic word, the wrong place, or a pool with poor photos (see .cache/photo-pools.html).</p><ul class="groups">${items.join("")}</ul>`;
}

function report(title: string, lines: string[], homepage: Story[], outcomes: Map<string, Outcome>, changed: Set<string>): string {
  const rows = homepage
    .map((story, n) => {
      const o = outcomes.get(story.id);
      if (!o) return "";
      const headline = story.writeup?.summary?.headline ?? story.headline.title;
      const picture = o.photo
        ? `<a href="${escape(o.photo.page)}"><img src="${escape(o.photo.src)}" alt="" loading="lazy"></a><div class="cap">${escape(o.photo.title ?? o.photo.subject)} · ${escape(o.photo.via)}</div>`
        : `<div class="none">no photo</div>`;
      const outlets = [...new Set(story.items.map((i) => i.source.id))].join(", ");
      return `<tr${changed.has(story.id) ? ' class="changed"' : ""}><td>${n + 1}</td><td>${picture}</td><td><b>${escape(headline)}</b><div class="meta">${escape(story.section)} · ${story.items.length} reports · ${escape(outlets)}</div><div class="why">${escape(o.why)}${changed.has(story.id) ? " · <b>pick changed on the second try</b>" : ""}</div></td></tr>`;
    })
    .join("\n");
  return `<!doctype html><meta charset="utf-8"><title>${escape(title)}</title>
<style>body{font:14px system-ui;margin:24px;max-width:1100px}td{vertical-align:top;padding:8px;border-bottom:1px solid #ddd}
img{width:220px;height:140px;object-fit:cover;border-radius:4px}.cap,.meta{color:#666;font-size:12px;max-width:220px}
.none{width:220px;height:140px;background:#eee;color:#888;display:flex;align-items:center;justify-content:center;border-radius:4px}
.why{margin-top:6px;color:#0a5}.changed{background:#fff6e0}pre{background:#f6f6f6;padding:12px}.groups>li{margin:8px 0}.groups ul{color:#444}</style>
<h1>${escape(title)}</h1><pre>${escape(lines.join("\n"))}</pre>${fallbackHtml(fallbacks(homepage, outcomes))}<h2>Every front-page story</h2><table>${rows}</table>`;
}

async function main(): Promise<void> {
  const folder = await editionFolder();
  const config = await loadSources();
  const handoff = await readHandoff(join(folder, "handoff", "edition.json.gz"));
  const { now, stories } = rebuildStories(handoff, new Map(config.sources.map((s) => [s.id, s])));
  const homepage = frontStories(stories, now, (s) => summarisable(s) !== null);
  const lines: string[] = [];
  const changed = new Set<string>();
  let shown: Map<string, Outcome>;
  let title: string;

  if (flag("replay")) {
    const up = await fetch(`${OLLAMA_URL}/api/tags`).then((r) => r.ok).catch(() => false);
    if (!up) throw new Error(`Ollama isn't answering at ${OLLAMA_URL}. Start it, with ${PICTURE_MODEL} pulled, and run again.`);
    const first = await replay(folder, stories, homepage, now, 1);
    shown = first.outcomes;
    title = `Picture replay of the ${now.toISOString().slice(0, 16)}Z edition`;
    lines.push(...summary("Replay", homepage, shown, first.trace.lost));
    if (flag("twice")) {
      const second = await replay(folder, stories, homepage, now, 2);
      for (const [id, a] of first.outcomes) {
        const b = second.outcomes.get(id);
        if (b && (a.photo?.src ?? "") !== (b.photo?.src ?? "")) changed.add(id);
      }
      lines.push(`Stable: the second try changed the pick for ${changed.size} of ${first.outcomes.size} stories.`);
    }
  } else {
    shown = await published(folder, stories);
    title = `Pictures in the ${now.toISOString().slice(0, 16)}Z edition`;
    const lost: Record<string, number> = {};
    for (const shard of await shardFolders(folder)) {
      const result = JSON.parse(await readFile(join(shard, "result.json"), "utf8")) as PictureShard;
      for (const [reason, n] of Object.entries(result.trace?.lost ?? {})) lost[reason] = (lost[reason] ?? 0) + n;
    }
    lines.push(...summary("Published", homepage, shown, lost));
  }

  const file = join(folder, "report.html");
  await writeFile(file, report(title, lines, homepage, shown, changed));
  console.log(lines.join("\n"));
  console.log(`\nReport with every front-page story and its photo: ${file}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
