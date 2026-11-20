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
const CALL_TIMEOUT_MS = 90_000;
const REPORTS_SHOWN = 6;
const TEXT_PER_REPORT = 300;
const ABOUT_SHOWN = 200;

export interface PictureModel {
  /** No new model calls after this time (ms since 1970). */
  until: number;
  /** Set once the server fails to answer, so the edition stops waiting on it. */
  down: boolean;
  calls: number;
}

export function pictureModel(minutes: number): PictureModel {
  return { until: Date.now() + minutes * 60_000, down: false, calls: 0 };
}

/** The story as the model may read it: the written headline and summary, then reports from outlets that allow AI use. */
export function storyForModel(story: Story): string | null {
  const lines: string[] = [];
  const written = story.writeup?.summary;
  if (written) lines.push(`Headline: ${written.headline}`, ...written.summary.slice(0, 3).map((c) => c.text));
  for (const item of story.items.filter((i) => i.source.ai_input_allowed).slice(0, REPORTS_SHOWN)) {
    const caption = item.caption ? ` (photo caption: ${item.caption})` : "";
    lines.push(`- ${item.title}${caption}. ${item.summary.slice(0, TEXT_PER_REPORT)}`.trim());
  }
  return lines.length ? lines.join("\n") : null;
}

async function ask<T>(model: PictureModel, prompt: string, schema: object): Promise<T | null> {
  if (model.down || Date.now() > model.until) return null;
  model.calls++;
  try {
    const res = await fetch(`${OLLAMA_URL}/api/generate`, {
      method: "POST",
      body: JSON.stringify({ model: PICTURE_MODEL, prompt, stream: false, think: false, format: schema, options: { temperature: 0 } }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Ollama ${res.status}`);
    const body = (await res.json()) as { response?: string };
    return JSON.parse(body.response ?? "") as T;
  } catch (err) {
    console.log(`Picture model unavailable: ${err instanceof Error ? err.message : err}`);
    model.down = true;
    return null;
  }
}

const SEARCH_SCHEMA = { type: "object", properties: { searches: { type: "array", items: { type: "string" }, maxItems: 4 } }, required: ["searches"] };

/** Three or four short searches for a photo that would suit the story, best first; null when the model is unavailable. */
export async function pictureSearches(model: PictureModel, text: string): Promise<string[] | null> {
  const prompt = `You choose a news photo from free photo libraries (Wikimedia Commons, Flickr).
Story:
${text}

Give 3 short searches (1-4 words each) for a photo that would suit this story, best first.
Prefer a named place, building, venue, team or organisation that appears in the story. Otherwise an everyday object or scene the story is about (for example "police car", "cricket stadium", "hospital emergency entrance", "data centre").
Never a person's name, never a victim, never a crime scene, never a logo or graphic.
Answer JSON only: {"searches": ["...", "...", "..."]}`;
  const answer = await ask<{ searches?: unknown }>(model, prompt, SEARCH_SCHEMA);
  if (!answer || !Array.isArray(answer.searches)) return null;
  return answer.searches.filter((s): s is string => typeof s === "string").map((s) => s.replace(/["“”]/g, "").trim()).filter((s) => s.length >= 3 && s.split(/\s+/).length <= 5);
}

const PICK_SCHEMA = { type: "object", properties: { photo: { type: "integer" } }, required: ["photo"] };

/** The number (1-based) of the photo that best suits the story, 0 when none does; null when the model is unavailable. */
export async function pickPhoto(model: PictureModel, text: string, photos: Photo[]): Promise<number | null> {
  if (!photos.length) return 0;
  const list = photos.map((p, i) => `${i + 1}. ${p.title ?? p.subject}${p.about ? ` — ${p.about.slice(0, ABOUT_SHOWN)}` : ""}`).join("\n");
  const prompt = `You choose the photo for a news story. Each photo is described by its own title and description.
Story:
${text}

Photos:
${list}

Choose the photo a careful news editor would put on this story: it shows the place, venue, organisation or thing the story is about. A photo of a different place, a different event, a different sport or a different species is wrong. A photo that only shares one word with the story is wrong. If none suits the story, answer 0.
Answer JSON only: {"photo": <number>}`;
  const answer = await ask<{ photo?: unknown }>(model, prompt, PICK_SCHEMA);
  if (!answer || typeof answer.photo !== "number" || !Number.isInteger(answer.photo)) return null;
  return answer.photo >= 0 && answer.photo <= photos.length ? answer.photo : 0;
}
