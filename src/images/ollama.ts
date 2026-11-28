import { USER_AGENT } from "../lib/http.js";
import type { Story } from "../lib/stories.js";
import type { Photo } from "./wikimedia.js";

/**
 * A small open model run by Ollama on the edition's own machine (free, nothing leaves GitHub). It does the two parts
 * of picture choice that need reading: what to search for, and which found photo suits the story. The code around it
 * still refuses people, victims, other places and graphics; the model only chooses among safe photos.
 * Only reports from outlets that allow AI use are shown to it, as for the summaries.
 */
const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://127.0.0.1:11434";
export const PICTURE_MODEL = process.env.PICTURE_MODEL ?? "qwen3.5:4b";
/** GitHub's machines have four slow cores and no graphics card: reading the prompt is most of each call, so it is kept short. */
const CALL_TIMEOUT_MS = 90_000;
const REPORTS_SHOWN = 3;
const TEXT_PER_REPORT = 160;
const ABOUT_SHOWN = 90;

export interface PictureModel {
  /** No new model calls after this time (ms since 1970). */
  until: number;
  /** Set once the server fails to answer several times running, so the edition stops waiting on it. */
  down: boolean;
  /** Failed calls in a row. A slow first load times out the calls in flight, then the model answers. */
  failures: number;
  calls: number;
  ms: number;
}

const FAILURES_BEFORE_DOWN = 3;

export function pictureModel(minutes: number): PictureModel {
  return { until: Date.now() + minutes * 60_000, down: false, failures: 0, calls: 0, ms: 0 };
}

/** The story as the model may read it: the written headline, then reports from outlets that allow AI use. */
export function storyForModel(story: Story): string | null {
  const lines: string[] = [];
  const written = story.writeup?.summary;
  if (written) lines.push(written.headline, written.summary[0]?.text ?? "");
  for (const item of story.items.filter((i) => i.source.ai_input_allowed).slice(0, REPORTS_SHOWN)) {
    const caption = item.caption ? ` (photo: ${item.caption.slice(0, TEXT_PER_REPORT)})` : "";
    lines.push(`- ${item.title}${caption}. ${written ? "" : item.summary.slice(0, TEXT_PER_REPORT)}`.trim());
  }
  const text = lines.filter(Boolean).join("\n");
  return text || null;
}

async function ask<T>(model: PictureModel, prompt: string, schema: object): Promise<T | null> {
  if (model.down || Date.now() >= model.until) return null;
  model.calls++;
  const started = Date.now();
  try {
    const res = await fetch(`${OLLAMA_URL}/api/generate`, {
      method: "POST",
      body: JSON.stringify({ model: PICTURE_MODEL, prompt, stream: false, think: false, format: schema, options: { temperature: 0 } }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Ollama ${res.status}`);
    const body = (await res.json()) as { response?: string };
    const answer = JSON.parse(body.response ?? "") as T;
    model.failures = 0;
    return answer;
  } catch (err) {
    console.log(`Picture model unavailable: ${err instanceof Error ? err.message : err}`);
    if (++model.failures >= FAILURES_BEFORE_DOWN) model.down = true;
    return null;
  } finally {
    model.ms += Date.now() - started;
  }
}

/** Run on the owner's computer only, so it can be larger than the edition's picture model. */
const POOL_LOOK_MODEL = process.env.POOL_LOOK_MODEL ?? "gemma4:e4b";
const POOL_LOOK_TIMEOUT_MS = 180_000;

/**
 * Whether a related-photo pool's file is free of what CLIP misses: a portrait or named person, an official at an
 * event, a military exercise, or a drawing (`npm run build-pools`, on this computer). Whether it shows the pool's
 * subject stays CLIP's job: asked that too, the small models called AFL "soccer" and refused most match photos.
 * Measured 28 Nov 2026 on 23 photos: gemma4:e4b 21 right (refused Perdue at the NYSE, Obama and Kerry in Television
 * cameras, a Korean military exercise in Rocket launches and a named player; passed all 14 AFL and rugby matches;
 * missed a posed tourist group and refused a Bloomberg terminal); qwen3.5:4b 16 right. Null when Ollama did not answer.
 */
export async function showsPoolSubject(subject: string, photo: Photo, modern = false): Promise<boolean | null> {
  const dated = modern ? "\n- it shows old or obsolete equipment: a beige or 1980s-1990s computer, a bulky CRT screen, an old circuit board or a museum exhibit" : "";
  try {
    const res = await fetch(photo.src.replace(/\/\d+px-/, "/330px-"), { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return null;
    const image = Buffer.from(await res.arrayBuffer()).toString("base64");
    const prompt = `A news site uses this photo as a generic background picture for stories about: ${subject}. Its file name is: "${photo.title ?? ""}".
Does the photo have any of these faults?
- it is a portrait or posed photo of one person or a small group, or the file name names a person
- it shows a politician or official at an event
- it shows soldiers, weapons or a military exercise (unless the subject is defence or the military)
- it is a drawing, painting, 3D render, diagram or screenshot${dated}
Nothing else is a fault: any sport, match action, crowds, stadiums, buildings, machines, workers and street scenes are fine.
Answer FAULT or FINE first, then at most ten words why.`;
    const answer = await fetch(`${OLLAMA_URL}/api/generate`, {
      method: "POST",
      body: JSON.stringify({ model: POOL_LOOK_MODEL, prompt, images: [image], stream: false, think: false, options: { temperature: 0 } }),
      signal: AbortSignal.timeout(POOL_LOOK_TIMEOUT_MS),
    });
    if (!answer.ok) return null;
    const text = (((await answer.json()) as { response?: string }).response ?? "").trim().toUpperCase();
    return /^\W*FINE/.test(text) ? true : /^\W*FAULT/.test(text) ? false : null;
  } catch {
    return null;
  }
}

const SEARCH_SCHEMA = { type: "object", properties: { searches: { type: "array", items: { type: "string" }, maxItems: 4 } }, required: ["searches"] };

/** Three or four short searches for a photo that would suit the story, best first; null when the model is unavailable. */
export async function pictureSearches(model: PictureModel, text: string): Promise<string[] | null> {
  const prompt = `Give 3 short photo searches (1-4 words) for this news story, best first: a named place, building, venue, team or organisation in the story, else an everyday thing it is about ("police car", "cricket stadium", "data centre"). The last search is always plain everyday words with no names, for what a photo of the story would show ("hair dye", "military drone", "city skyline"): a product or brand name alone often finds nothing. Never a person's name, a victim, a crime scene or a logo.
Story:
${text}
JSON: {"searches": ["...", "...", "..."]}`;
  const answer = await ask<{ searches?: unknown }>(model, prompt, SEARCH_SCHEMA);
  if (!answer || !Array.isArray(answer.searches)) return null;
  return answer.searches.filter((s): s is string => typeof s === "string").map((s) => s.replace(/["“”]/g, "").trim()).filter((s) => s.length >= 3 && s.split(/\s+/).length <= 5);
}

const PICK_SCHEMA = { type: "object", properties: { photo: { type: "integer" } }, required: ["photo"] };

/** The number (1-based) of the photo that best suits the story, 0 when none does; null when the model is unavailable. */
export async function pickPhoto(model: PictureModel, text: string, photos: Photo[]): Promise<number | null> {
  if (!photos.length) return 0;
  const list = photos.map((p, i) => `${i + 1}. ${p.title ?? p.subject}${p.about ? ` — ${p.about.slice(0, ABOUT_SHOWN)}` : ""}`).join("\n");
  const prompt = `Pick the photo a careful news editor would put on this story: it clearly shows the person, place, venue, organisation or thing the story is about. A different place, country, event, sport or species is wrong; sharing one word is not enough. Often none suits: then answer 0. A wrong photo is worse than none.
Story:
${text}
Photos:
${list}
JSON: {"photo": <number>}`;
  const answer = await ask<{ photo?: unknown }>(model, prompt, PICK_SCHEMA);
  if (!answer || typeof answer.photo !== "number" || !Number.isInteger(answer.photo)) return null;
  return answer.photo >= 0 && answer.photo <= photos.length ? answer.photo : 0;
}
