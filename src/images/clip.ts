import { AutoProcessor, AutoTokenizer, CLIPTextModelWithProjection, CLIPVisionModelWithProjection, RawImage, env } from "@huggingface/transformers";
import { USER_AGENT } from "../lib/http.js";

/**
 * CLIP (OpenAI's open image-and-text model, MIT licence, about 150 MB) run on this machine: how well a photo's pixels
 * match a line of text. Free, nothing sent anywhere. Only text from outlets that allow AI use, or our own written
 * headline, may be passed in.
 */
const MODEL = process.env.CLIP_MODEL ?? "Xenova/clip-vit-base-patch32";
const IMAGE_TIMEOUT_MS = 15_000;

interface Clip {
  text: (texts: string[]) => Promise<Float32Array[]>;
  image: (image: RawImage) => Promise<Float32Array>;
}

let loading: Promise<Clip> | null = null;

function load(): Promise<Clip> {
  loading ??= (async () => {
    env.cacheDir = ".cache/models";
    const [tokenizer, processor, textModel, visionModel] = await Promise.all([
      AutoTokenizer.from_pretrained(MODEL),
      AutoProcessor.from_pretrained(MODEL),
      CLIPTextModelWithProjection.from_pretrained(MODEL, { dtype: "q8" }),
      CLIPVisionModelWithProjection.from_pretrained(MODEL, { dtype: "q8" }),
    ]);
    return {
      text: async (texts) => {
        const { text_embeds } = await textModel(tokenizer(texts, { padding: true, truncation: true }));
        return (text_embeds.tolist() as number[][]).map(unit);
      },
      image: async (image) => {
        const { image_embeds } = await visionModel(await processor(image));
        return unit((image_embeds.tolist() as number[][])[0]!);
      },
    };
  })();
  return loading;
}

function unit(values: number[]): Float32Array {
  const norm = Math.hypot(...values) || 1;
  return Float32Array.from(values, (v) => v / norm);
}

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

const images = new Map<string, Promise<Float32Array | null>>();

/** The photo's vector, once per file per run; null when it cannot be fetched or read. */
function imageVector(clip: Clip, src: string): Promise<Float32Array | null> {
  let vector = images.get(src);
  if (!vector) {
    vector = (async () => {
      try {
        const res = await fetch(src, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
        if (!res.ok) return null;
        return await clip.image(await RawImage.fromBlob(await res.blob()));
      } catch {
        return null;
      }
    })();
    images.set(src, vector);
  }
  return vector;
}

/**
 * How well each photo matches the text: cosine similarity, about 0.2 for unrelated and 0.3 or more for a good match.
 * A photo that cannot be fetched scores null. Null overall when the model cannot be loaded.
 */
export async function photoScores(text: string, srcs: string[]): Promise<(number | null)[] | null> {
  if (process.env.CLIP === "off") return null;
  try {
    const clip = await load();
    const [words] = await clip.text([text]);
    return await Promise.all(srcs.map(async (src) => {
      const vector = await imageVector(clip, src);
      return vector ? dot(words!, vector) : null;
    }));
  } catch (err) {
    loading = null;
    console.log(`Photo scoring skipped (${err instanceof Error ? err.message : err}).`);
    return null;
  }
}
