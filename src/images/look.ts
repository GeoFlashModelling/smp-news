import { USER_AGENT } from "../lib/http.js";
import type { ImageCache } from "./cache.js";
import { fileKey } from "./library.js";
import type { Photo } from "./wikimedia.js";

/**
 * A vision model looks at the photo itself before it goes on a front-page story: the picture model only reads file
 * names and descriptions, which is how a deer came to illustrate a cricket story. It runs on Cloudflare Workers AI's
 * free daily allowance (10,000 neurons from midnight UTC, about 30 a look). The account is on Cloudflare's free plan,
 * where a used-up allowance fails and never bills. A second vision model takes over when the first cannot answer. No answer keeps the picture model's
 * choice, as before. (GitHub Models, once a second free service, was retired on 30 July 2026.)
 */
/** Gemma 4 spends its answer on reasoning and returns nothing (21 Nov 2026), so it only stands in for Llama. */
const VISION_MODELS = ["@cf/meta/llama-4-scout-17b-16e-instruct", "@cf/google/gemma-4-26b-a4b-it"];
/** Per picture machine per edition. Answers are kept a week, so most editions need far fewer looks than this. */
const LOOKS_PER_EDITION = 8;
const TIMEOUT_MS = 45_000;

interface Service {
  name: string;
  url: string;
  token: string;
  model: string;
  /** Set after a failure, so the edition stops asking a service that is down or out of allowance. */
  down: boolean;
}

export interface Looker {
  services: Service[];
  left: number;
  asked: number;
  refused: number;
  by: Record<string, number>;
}

export function looker(): Looker {
  const { CF_AI_TOKEN, CF_ACCOUNT_ID } = process.env;
  const url = `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/ai/v1/chat/completions`;
  const services: Service[] = CF_AI_TOKEN && CF_ACCOUNT_ID ? VISION_MODELS.map((model) => ({ name: model.split("/").pop()!, url, token: CF_AI_TOKEN, model, down: false })) : [];
  return { services, left: services.length ? LOOKS_PER_EDITION : 0, asked: 0, refused: 0, by: {} };
}

/** The page's thumbnail, sent as data so the services need not fetch from Commons themselves. */
async function asData(src: string): Promise<string | null> {
  try {
    const res = await fetch(src, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    const type = res.headers.get("content-type") ?? "image/jpeg";
    return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
  } catch {
    return null;
  }
}

async function ask(service: Service, prompt: string, image: string): Promise<boolean | null> {
  try {
    const res = await fetch(service.url, {
      method: "POST",
      headers: { authorization: `Bearer ${service.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: service.model,
        messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: image } }] }],
        max_completion_tokens: 400,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 160)}`);
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const answer = body.choices?.[0]?.message?.content?.trim().toUpperCase() ?? "";
    if (/^\W*YES/.test(answer)) return true;
    if (/^\W*NO/.test(answer)) return false;
    throw new Error(`unclear answer "${answer.slice(0, 60)}"`);
  } catch (err) {
    console.log(`Photo check (${service.name}) unavailable: ${err instanceof Error ? err.message : err}`);
    service.down = true;
    return null;
  }
}

/**
 * Whether the photo suits the story, as a careful editor would judge on seeing it: true, false, or null when no
 * service answered or this edition's looks are used up. Each answer is kept for a week for that story and file.
 */
export async function looksRight(eye: Looker, cache: ImageCache, storyId: string, headline: string, story: string, photo: Photo): Promise<boolean | null> {
  const key = `look:${storyId}:${fileKey(photo.src)}`;
  const known = cache.get<boolean>(key);
  if (known !== undefined) return known;
  if (eye.left <= 0) return null;
  const image = await asData(photo.src);
  if (!image) return null;
  eye.left--;
  const prompt = `You are the picture editor of a news site. This photo is proposed for the story below.
Answer YES only if the photo plainly shows the person, place, venue, organisation or thing the story is about, so a reader would see why it is there. Answer NO if it shows something else: another place, sport, event or animal, a logo or graphic, or a scene with no clear link. A wrong photo is worse than none.
Headline: ${headline}
Story: ${story}
Photo caption: ${photo.title ?? photo.subject}
Answer YES or NO first, then at most ten words why.`;
  for (const service of eye.services) {
    if (service.down) continue;
    const verdict = await ask(service, prompt, image);
    if (verdict === null) continue;
    eye.asked++;
    eye.by[service.name] = (eye.by[service.name] ?? 0) + 1;
    if (!verdict) {
      eye.refused++;
      console.log(`Photo check refused "${photo.title ?? photo.subject}" for "${headline}".`);
    }
    cache.set(key, verdict);
    return verdict;
  }
  return null;
}

/** The answer already given for this story and file, without asking again. */
export function lookedWrong(cache: ImageCache, storyId: string, photo: Photo): boolean {
  return cache.get<boolean>(`look:${storyId}:${fileKey(photo.src)}`) === false;
}
