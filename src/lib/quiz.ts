import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { geminiJson, GeminiDailyQuotaError } from "../ai/gemini.js";
import { USER_AGENT } from "./http.js";

/**
 * The daily quiz: 10 multiple-choice general-knowledge questions from the Open Trivia Database (opentdb.com,
 * CC BY-SA 4.0, credit required): 3 easy, 3 medium, 3 hard and 1 random. Chosen once per Perth day and kept in a
 * state file, so every edition that day shows the same quiz; questions already used are remembered so they don't
 * come back.
 *
 * OpenTDB's difficulty is whatever the question's author chose, and it is often wrong for Australian readers
 * ("Mean Girls" trivia as easy, a centipede's legs as hard). Each question is rated again: Gemini estimates the share
 * of Australian adults who would pick the right answer, and the bands are taken from that share.
 */
export interface Question {
  question: string;
  answers: string[];
  /** Index of the right answer in `answers`. */
  correct: number;
  category: string;
  difficulty: "easy" | "medium" | "hard";
  /** The tenth question, from any band. */
  random?: boolean;
  /** Estimated share of Australian adults who get it right, 0–100. */
  percent?: number;
}

export interface Quiz {
  /** Perth calendar date, YYYY-MM-DD. */
  day: string;
  questions: Question[];
  /** "model" when Gemini rated the questions, "guess" when the local estimate did. */
  rated?: "model" | "guess";
}

interface State {
  quiz: Quiz | null;
  /** Questions used before, so the daily quiz doesn't repeat them. */
  seen: string[];
}

interface Candidate extends Omit<Question, "difficulty"> {
  labelled: Question["difficulty"];
  percent: number;
}

const API = "https://opentdb.com/api.php?amount=50&type=multiple&encode=url3986";
const LABELS: Question["difficulty"][] = ["easy", "medium", "hard"];
const PER_BAND = 3;
const QUESTIONS = PER_BAND * LABELS.length + 1;
const MAX_PER_CATEGORY = 2;
const MAX_SEEN = 5000;
/** The API allows one request every 5 seconds per address. */
const API_GAP_MS = 5_500;
const TIMEOUT_MS = 15_000;

/**
 * Bands by the estimated share answering right (four options, so a blind guess is 25%). Below the hard band a
 * question is too obscure or a trick, and is left out. Each band prefers questions near its middle.
 */
const BANDS: Record<Question["difficulty"], { min: number; max: number; aim: number }> = {
  easy: { min: 75, max: 100, aim: 88 },
  medium: { min: 50, max: 74, aim: 62 },
  hard: { min: 25, max: 49, aim: 38 },
};
const TOO_OBSCURE = 20;
/** Free key, tried in order: the quiz is one call a day. */
const RATING_MODELS = ["gemini-3.5-flash", "gemini-3-flash-preview", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite"];

/** Niche, very American or divisive categories that make a poor general quiz for Australian readers. */
const LEFT_OUT = /video games|anime|board games|comics|cartoon|computers|gadgets|politics|celebrities|vehicles/i;
const UNSUITABLE = /\*|\bf\W?\W?\W?k\b|fuck|shit|nazi|hitler|porn|drugs?\b|breasts?|sex|penis|vagina|nude|naked|suicide|rape/i;
/** American leagues and trivia that few Australians would know. */
const US_ONLY = /\b(MLS|NFL|NBA|NHL|MLB|NCAA|WNBA|NASCAR|Daytona|Indy(?:Car| 500)|Indianapolis 500|Super Bowl|World Series|Stanley Cup|American football|baseball|U\.?S\.? states?|American states?|which state|state capital|zip code|Thanksgiving|presidents?|Congress|Senate|sports teams)\b/i;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const perthDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Australia/Perth" });

/** A fixed shuffle per day and question, so every page in an edition (and every edition that day) agrees. */
function seeded(seed: string): () => number {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

async function fetchBatch(difficulty: Question["difficulty"]): Promise<any[]> {
  const res = await fetch(`${API}&difficulty=${difficulty}`, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Open Trivia DB ${res.status}`);
  const body = (await res.json()) as { response_code: number; results?: any[] };
  if (body.response_code !== 0) throw new Error(`Open Trivia DB response code ${body.response_code}`);
  return body.results ?? [];
}

/** The suitable questions of one batch, not seen before, with their answers shuffled for the day. */
function suitable(raw: any[], seen: Set<string>, day: string): Candidate[] {
  const decode = (s: string) => decodeURIComponent(s).trim();
  const out: Candidate[] = [];
  for (const r of raw) {
    const question = decode(r.question);
    const category = decode(r.category).replace(/^(Entertainment|Science): /, "");
    const right = decode(r.correct_answer);
    const wrong = (r.incorrect_answers as string[]).map(decode);
    const all = [question, right, ...wrong].join(" ");
    if (seen.has(question) || LEFT_OUT.test(decode(r.category)) || UNSUITABLE.test(all) || US_ONLY.test(all) || wrong.length !== 3) continue;
    const random = seeded(`${day}|${question}`);
    const answers = [right, ...wrong].map((a) => ({ a, k: random() })).sort((x, y) => x.k - y.k).map((x) => x.a);
    const labelled = decode(r.difficulty) as Question["difficulty"];
    out.push({ question, answers, correct: answers.indexOf(right), category, labelled, percent: guessPercent(question, right, category, labelled) });
  }
  return out;
}

/**
 * The local estimate, used when no model answers: the author's label moved by what usually makes a question harder
 * for a general reader (a year or number to recall, a long question, a film or song detail).
 */
export function guessPercent(question: string, right: string, category: string, labelled: Question["difficulty"]): number {
  let percent = { easy: 80, medium: 58, hard: 38 }[labelled];
  if (/^\d[\d,.]*$/.test(right) || /\b(which|what) year\b|\bhow many\b/i.test(question)) percent -= 12;
  if (question.length > 110) percent -= 6;
  if (/^(Film|Music|Television|Musicals & Theatres|Books)$/.test(category) && /"[^"]+"|\bin the (film|movie|song|album|show|series)\b/i.test(question)) percent -= 10;
  if (/^(General Knowledge|Geography|Science & Nature|Animals)$/.test(category)) percent += 4;
  return Math.max(0, Math.min(100, percent));
}

const RATING_SYSTEM = `You judge pub-quiz questions for an Australian news site's daily quiz.
For each question, estimate the percentage (0-100) of Australian adults who would choose the right answer from the four options shown.
Four options means a blind guess is right 25% of the time, so a question almost nobody knows still scores about 25; a misleading trick question can score lower.
Think about the general public, not quiz fans: everyday facts, school basics and very famous people and places score high; specialist, foreign-niche, exact numbers, years and minor characters score low.
Calibration examples: "What is the capital of France?" 96. "Which planet is known as the Red Planet?" 92. "Who painted the Mona Lisa?" 86. "What is the chemical symbol for potassium?" 52. "In which year did the Battle of Hastings take place?" 40. "Which genre of hip hop does MC Frontalot rap?" 22.
Rate every question by its id.`;

const RATING_SCHEMA = {
  type: "object",
  properties: {
    ratings: {
      type: "array",
      items: { type: "object", properties: { id: { type: "integer" }, percent: { type: "integer" } }, required: ["id", "percent"] },
    },
  },
  required: ["ratings"],
};

/** Gemini's estimate for every candidate it rated; false when no model answered (the local estimate stands). */
async function rateByModel(candidates: Candidate[]): Promise<boolean> {
  if (!process.env.GEMINI_API_KEY || !candidates.length) return false;
  const lines = candidates.map((c, id) => JSON.stringify({ id, category: c.category, question: c.question, options: c.answers, answer: c.answers[c.correct] })).join("\n");
  for (const model of RATING_MODELS) {
    try {
      const reply = await geminiJson(model, RATING_SYSTEM, lines, RATING_SCHEMA, { retries: 1, maxOutputTokens: 12_000, timeoutMs: 60_000 });
      const ratings = (reply.json as { ratings?: { id: number; percent: number }[] } | null)?.ratings ?? [];
      let rated = 0;
      for (const { id, percent } of ratings) {
        const c = candidates[id];
        if (!c || !Number.isFinite(percent)) continue;
        c.percent = Math.max(0, Math.min(100, Math.round(percent)));
        rated++;
      }
      if (rated >= candidates.length * 0.8) {
        console.log(`Quiz rated by ${model}: ${rated} of ${candidates.length} questions.`);
        return true;
      }
      console.log(`Quiz rating by ${model} covered only ${rated} of ${candidates.length} questions.`);
    } catch (err) {
      console.log(`Quiz rating by ${model} failed: ${err instanceof Error ? err.message : err}`);
      if (!(err instanceof GeminiDailyQuotaError) && !/404|not found/i.test(String(err))) break;
    }
  }
  for (const c of candidates) c.percent = guessPercent(c.question, c.answers[c.correct]!, c.category, c.labelled);
  return false;
}

export function bandOf(percent: number): Question["difficulty"] | null {
  for (const label of LABELS) if (percent >= BANDS[label].min && percent <= BANDS[label].max) return label;
  return null;
}

/**
 * Three questions from each band, nearest the band's middle first and no more than two per category, then one random
 * question from what is left. Easiest first, the random one last. Null when a band is short.
 */
export function chooseQuestions(candidates: Candidate[], day: string): Question[] | null {
  const perCategory = new Map<string, number>();
  const room = (c: Candidate) => (perCategory.get(c.category) ?? 0) < MAX_PER_CATEGORY;
  const taken = new Set<Candidate>();
  const take = (c: Candidate, difficulty: Question["difficulty"], random = false): Question => {
    taken.add(c);
    perCategory.set(c.category, (perCategory.get(c.category) ?? 0) + 1);
    return { question: c.question, answers: c.answers, correct: c.correct, category: c.category, difficulty, percent: c.percent, ...(random ? { random: true } : {}) };
  };
  const usable = candidates.filter((c) => c.percent >= TOO_OBSCURE);
  const chosen: Question[] = [];
  // Hard first: it has the fewest candidates, so it chooses its categories before the others use them up.
  const byBand: Record<string, Question[]> = {};
  for (const label of ["hard", "medium", "easy"] as const) {
    const { aim } = BANDS[label];
    const band = usable.filter((c) => bandOf(c.percent) === label).sort((a, b) => Math.abs(a.percent - aim) - Math.abs(b.percent - aim));
    byBand[label] = [];
    for (const c of band) {
      if (byBand[label].length === PER_BAND) break;
      if (room(c)) byBand[label].push(take(c, label));
    }
    if (byBand[label].length < PER_BAND) return null;
  }
  for (const label of LABELS) chosen.push(...byBand[label]!);
  const rest = usable.filter((c) => !taken.has(c) && room(c) && bandOf(c.percent));
  if (!rest.length) return null;
  const pickRandom = rest[Math.floor(seeded(`${day}|random`)() * rest.length)]!;
  chosen.push(take(pickRandom, bandOf(pickRandom.percent)!, true));
  return chosen;
}

/** Today's quiz: from the state file if already chosen, otherwise fresh. null if none could be put together. */
export async function loadQuiz(stateFile: string, now: Date): Promise<Quiz | null> {
  const day = perthDay(now);
  let state: State = { quiz: null, seen: [] };
  try {
    state = JSON.parse(await readFile(stateFile, "utf8")) as State;
  } catch {
    // first run or unreadable file: start empty
  }
  if (state.quiz?.day === day && state.quiz.questions.length === QUESTIONS) return state.quiz;

  const seen = new Set(state.seen);
  const candidates: Candidate[] = [];
  const asked = new Set<string>();
  for (const [n, label] of LABELS.entries()) {
    if (n > 0) await sleep(API_GAP_MS);
    try {
      for (const c of suitable(await fetchBatch(label), seen, day)) {
        if (asked.has(c.question)) continue;
        asked.add(c.question);
        candidates.push(c);
      }
    } catch (err) {
      console.log(`Quiz questions unavailable (${label}): ${err instanceof Error ? err.message : err}`);
    }
  }
  const rated = (await rateByModel(candidates)) ? "model" : "guess";
  const questions = chooseQuestions(candidates, day);
  if (!questions) {
    console.log(`Quiz: not enough questions in every band from ${candidates.length} candidates.`);
    return state.quiz?.questions.length === QUESTIONS ? state.quiz : null;
  }
  for (const q of questions) seen.add(q.question);
  const quiz: Quiz = { day, questions, rated };
  await mkdir(dirname(stateFile), { recursive: true });
  await writeFile(stateFile, JSON.stringify({ quiz, seen: [...seen].slice(-MAX_SEEN) } satisfies State));
  return quiz;
}
