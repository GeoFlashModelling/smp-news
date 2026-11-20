/**
 * Picture hints from an outlet caption (when the feed has one) and then the report titles.
 * A proper noun that names a thing comes first, then other nouns, then an adjective only when it sits on one of those nouns.
 * Nothing here is sent to a model. Words that are not in the text are not hints.
 */

const STOP = new Set(
  ["the", "and", "for", "from", "with", "that", "this", "have", "been", "were", "was", "are", "its", "his", "her", "their", "into", "over", "under", "more", "than", "after", "before", "about", "says", "said", "will", "has", "did", "not", "but", "you", "our", "who", "how", "why", "what", "when", "where"].map((w) => w),
);

/** Headline furniture, not a thing to photograph. */
const GENERIC = new Set(
  ["news", "world", "today", "update", "updates", "live", "breaking", "video", "photo", "photos", "watch", "analysis", "opinion", "exclusive", "report", "reports", "images", "image", "satellite", "damage", "strikes", "strike", "show", "shows", "connecting"].map((w) => w),
);

/** The last word of a named thing: "Kerch Bridge", "Sydney Harbour". */
const LANDMARK_WORD = /^(bridges?|palaces?|cathedrals?|stadiums?|parliaments?|airports?|harbours?|harbors?|stations?|hospitals?|universit(?:y|ies)|museums?|towers?|buildings?)$/i;

const ADJECTIVE = /^\p{Lu}\p{L}{3,}(?:ian|ese|ish|ic|al|ous|ern)$/u;

function strip(word: string): string {
  return word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}'’.-]+$/gu, "");
}

function wordsOf(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

/** Every content word of the hint is in the story text. A hint with no such word is dropped. */
function wordsIn(hint: string, story: string): boolean {
  const words = hint.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4);
  if (!words.length) return false;
  const have = story.toLowerCase();
  return words.every((w) => have.includes(w));
}

function landmarkPhrases(text: string): string[] {
  const words = wordsOf(text);
  const found: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const bare = strip(words[i] ?? "");
    if (!bare || !LANDMARK_WORD.test(bare)) continue;
    const name: string[] = [];
    for (let j = i - 1; j >= 0 && name.length < 3; j--) {
      const prev = strip(words[j] ?? "");
      if (!prev || STOP.has(prev.toLowerCase()) || !/^\p{Lu}/u.test(prev)) break;
      name.unshift(prev);
    }
    const tidy = `${name.join(" ")} ${bare}`.replace(/\s+/g, " ").replace(/^(?:\p{Lu}[\p{L}'’.-]+['’]s\s+)+/u, "").trim();
    if (tidy.split(" ").length < 2 || found.some((f) => f.toLowerCase() === tidy.toLowerCase())) continue;
    found.push(tidy);
  }
  return found.sort((a, b) => b.split(" ").length - a.split(" ").length);
}

function properPhrases(text: string): string[] {
  const found: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length >= 2 && run.length <= 4) {
      const phrase = run.join(" ");
      const last = run[run.length - 1] ?? "";
      if (!LANDMARK_WORD.test(last)) found.push(phrase);
    }
    run = [];
  };
  for (const raw of wordsOf(text)) {
    const bare = strip(raw).replace(/['’]s$/u, "");
    if (/^\p{Lu}[\p{L}'’.-]*$/u.test(bare) && !STOP.has(bare.toLowerCase())) run.push(bare);
    else flush();
  }
  flush();
  return found;
}

function singleNouns(text: string): string[] {
  const found: string[] = [];
  for (const raw of wordsOf(text)) {
    const bare = strip(raw).replace(/['’]s$/u, "");
    if (bare.includes("-") || !/^\p{Lu}\p{L}{3,}$/u.test(bare)) continue;
    if (STOP.has(bare.toLowerCase()) || GENERIC.has(bare.toLowerCase()) || LANDMARK_WORD.test(bare)) continue;
    found.push(bare);
  }
  return found;
}

function adjectiveNouns(text: string): string[] {
  const words = wordsOf(text);
  const found: string[] = [];
  for (let i = 0; i < words.length - 1; i++) {
    const adj = strip(words[i] ?? "");
    const noun = strip(words[i + 1] ?? "").replace(/['’]s$/u, "");
    if (!ADJECTIVE.test(adj) || !/^\p{Lu}/u.test(noun)) continue;
    if (STOP.has(noun.toLowerCase()) || GENERIC.has(noun.toLowerCase())) continue;
    found.push(`${adj} ${noun}`);
  }
  return found;
}

/**
 * Ordered hints. Caption text is read before titles. At most `max` hints (six): a named thing, then other nouns.
 */
export function imageHints(input: { titles: string[]; caption?: string }, max = 6): string[] {
  const texts = [input.caption ?? "", ...input.titles].map((t) => t.trim()).filter(Boolean);
  const story = texts.join(" ");
  const hints: string[] = [];
  const add = (hint: string) => {
    const tidy = hint.replace(/\s+/g, " ").trim();
    if (tidy.length < 5 || hints.some((h) => h.toLowerCase() === tidy.toLowerCase())) return;
    if (!wordsIn(tidy, story)) return;
    hints.push(tidy);
  };
  const tiers = [texts.flatMap(landmarkPhrases), texts.flatMap(properPhrases), texts.flatMap(singleNouns), texts.flatMap(adjectiveNouns)];
  for (const tier of tiers) for (const hint of tier) add(hint);
  return hints.slice(0, max);
}

/** The photo's own caption contains the hint. "Kerch Bridge" does not match a picture of the Earth. */
export function captionHasHint(photo: { subject: string; title?: string }, hint: string): boolean {
  const words = hint.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
  if (!words.length) return false;
  const text = `${photo.title ?? ""} ${photo.subject}`.toLowerCase();
  return words.every((w) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${w}(?:$|[^\\p{L}\\p{N}])`, "u").test(text));
}

/** Words a camera file adds. They are not a second subject. */
const CAMERA = new Set(
  ["portrait", "photo", "photos", "image", "images", "view", "views", "aerial", "skyline", "panorama", "official", "cropped", "crop", "photograph", "photographs", "night", "daytime", "interior", "exterior", "entrance", "outside", "inside", "front", "highres", "geograph", "commons", "wikipedia", "original", "color", "colour", "horizontal", "vertical", "wide", "closeup", "detail", "details", "scene", "scenes", "showing", "taken", "untitled", "flickr"].map((w) => w),
);

function contentWords(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 4 && !/^\d+$/.test(word));
}

function wordAgrees(word: string, storyWords: Set<string>): boolean {
  if (storyWords.has(word)) return true;
  if (word.length < 5) return false;
  for (const have of storyWords) {
    if (have.length < 5) continue;
    if (word.startsWith(have) || have.startsWith(word)) return true;
  }
  return false;
}

/**
 * The hint is in the photo's name, and every other word in that name is in the story or is a camera word.
 * One shared word is not a decision: "Apple" does not take a picture of the fruit, and "Lloyd" does not take Carli Lloyd.
 */
export function titleAgrees(photo: { subject: string; title?: string }, hint: string, story: string): boolean {
  if (!captionHasHint(photo, hint)) return false;
  const storyWords = new Set(contentWords(story));
  const hintWords = new Set(contentWords(hint));
  const name = contentWords(`${photo.title ?? ""} ${photo.subject}`);
  if (!name.length) return false;
  return name.every((word) => hintWords.has(word) || CAMERA.has(word) || wordAgrees(word, storyWords));
}
