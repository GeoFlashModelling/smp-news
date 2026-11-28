import { readFile } from "node:fs/promises";
import { saysMixed } from "../lib/apart.js";
import { fetchArticle } from "../lib/article.js";
import { saveState } from "../lib/state-file.js";
import type { Story } from "../lib/stories.js";
import { geminiJson, GeminiDailyQuotaError } from "./gemini.js";
import { legalMode, type LegalMode } from "./legal-risk.js";
import type { ModelReply } from "./ollama.js";
import { ownerCount, selectSources, summarySentences, SYSTEM_PROMPT, userPrompt, type SourceBlock } from "./prompt.js";
import { namedByOutlets } from "./named.js";
import type { StorySummary } from "./schema.js";
import { POINTS_BACK, validateSummary } from "./validate.js";

/** The outlet behind a citation label (S1, S2, ...), kept with the summary so the labels still resolve next hour. */
export interface CitedSource {
  name: string;
  url: string;
}

export interface StoryWriteup {
  /** null when every model's answer failed the checks; the story shows headlines only until its coverage changes. */
  summary: StorySummary | null;
  sources: Record<string, CitedSource>;
  /** Owner groups the model was given; a rewrite needs enough new ones. */
  owners: string[];
  model: string;
  paid: boolean;
  written: string;
  /** Failed attempts in a row; a failed story is tried again after a gap, up to MAX_FAILURES times. */
  failures?: number;
  /** Version of the court and crime rules a careful write-up passed; older ones are rewritten, never shown. */
  legalRules?: number;
  /** Written under the sensitive-story rules (legal mode "brief"). */
  brief?: boolean;
  /** Write-up format; 1 (or missing) is the old 2-to-4-sentence summary. */
  format?: number;
  /** Full articles (from sources whose terms allow it) the paid model read as well as the descriptions. */
  articles?: number;
  /** Version of the support checks a failed write-up failed; failures under older checks are tried afresh. */
  checks?: number;
  /** Written knowing which people the outlets name themselves (named.ts). */
  naming?: number;
  /** Last edition the story was shown in; kept KEEP_DAYS after that, so a long-running story isn't written again. */
  seen?: string;
}

/** Bump when the court and crime rules tighten, so every careful write-up is rewritten under the new rules. */
const LEGAL_RULES = 2;
/**
 * 2: summaries sized to the material, up to three paragraphs (8 Nov 2026). 3: the summary is the whole write-up, plus
 * real disagreements only (28 Nov 2026); a 3 is needed to show its differences list. Only write-ups older than
 * REWRITE_FORMAT are rewritten, so the change doesn't spend a day's allowance rewriting the site. 4: an opening sentence that
 * stands on its own, and an owner's other reports as material (28 Nov 2026); older write-ups are rewritten once only
 * when they are one or two sentences and the reports now hold twice that, or they open mid-story (`needsFuller`).
 */
export const FORMAT = 4;
const REWRITE_FORMAT = 2;
/** Bump when the support checks are relaxed or fixed, so stories that failed the old ones are tried again (10 Nov 2026: brief stories need one sentence; headline openers, country aliases, one dropped sentence in three; Title Case headlines not read as names. 28 Nov 2026: no quotes; names run into numbers, initials and NZ/America; half the sentences may be dropped). */
const CHECKS = 5;
/** Court and crime stories may name people the outlets name (11 Nov 2026); older write-ups that could are rewritten once. */
const NAMING = 1;

/** A write-up that may still be shown: careful ones must have passed the current court and crime rules, sensitive ones the brief rules. */
function stillValid(w: StoryWriteup | undefined, mode: LegalMode): w is StoryWriteup {
  if (!w?.summary || META_HEADLINE.test(w.summary.headline)) return false;
  if (mode === "brief") return w.brief === true;
  return mode === "normal" || (w.legalRules ?? 0) >= LEGAL_RULES;
}
const META_HEADLINE = /\b(provided sources?|no (relevant )?(news )?event|not enough information)\b/i;

interface State {
  version: number;
  writeups: Record<string, StoryWriteup>;
  /** Paid spend so far on one Perth calendar day, in Australian dollars. */
  spend: { day: string; aud: number };
  /** Free models whose daily allowance ran out, and the Pacific-time day it ran out (Google resets at midnight there). */
  exhausted: Record<string, string>;
  /** Stories waiting to be written or rewritten (story id → when they started waiting), until a free model has room. */
  pending?: Record<string, string>;
}

const STATE_VERSION = 1;
const KEEP_DAYS = 3;
const MIN_SOURCES = 2;
/** A single-outlet story needs a description of at least this length; a one-line teaser is too thin to write from. */
const SINGLE_MIN_CHARS = 120;
/** Rewrite when this many owner groups the summary didn't use have joined, at most once per gap (owner, 12 Nov 2026: was 2 and 3 h). */
const REWRITE_NEW_OWNERS = 3;
const REWRITE_GAP_HOURS = 6;
/**
 * Share of the reports a summary was written from that must still be in the story. Below this the story's reports are
 * about another event: the old summary is not shown, and the story is written afresh from the reports it has now
 * (owner, 20 Nov 2026: a cricket summary sat over three reports of a police-shooting inquest).
 */
const KEPT_SHARE = 0.5;

/** The summary was written from reports that have mostly left this story. */
export function drifted(prev: StoryWriteup, story: Story): boolean {
  const before = Object.values(prev.sources);
  if (!before.length) return false;
  const urls = new Set(story.items.map((i) => i.url));
  return before.filter((s) => urls.has(s.url)).length < before.length * KEPT_SHARE;
}
/** A summary that failed its checks is tried again after this gap, up to MAX_FAILURES times. */
const RETRY_GAP_HOURS = 3;
const MAX_FAILURES = 3;

/** Free key, best writing first. Flash models allow ~20 requests a day each; Flash-Lite ~500. */
const FREE_FLASH = ["gemini-3.5-flash", "gemini-3.6-flash", "gemini-3.7-flash", "gemini-3.8-flash", "gemini-3-flash-preview"];
const FREE_LITE = ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"];
/** Keeps each model under its free per-minute limit (15 a minute for Flash-Lite, fewer for Flash). */
const MIN_GAP_MS: Record<string, number> = { lite: 4_500, flash: 12_500 };
const COOL_MS = 60_000;
/** The paid key has no free-tier per-minute limit; a short gap just keeps bursts polite. */
const PAID_GAP_MS = 400;

/** Paid prices in US$ per million tokens [input, output]; a model missing here is never used with the paid key. */
export const PAID_PRICES: Record<string, [number, number]> = {
  "gemini-3.1-flash-lite": [0.25, 1.5],
  "gemini-3.5-flash-lite": [0.3, 2.5],
  "gemini-3.8-flash": [0.75, 3.75],
};
const DEFAULT_PAID_MODEL = "gemini-3.1-flash-lite";
/** Deliberately high, so the limits below err on the safe side when the exchange rate moves. */
export const AUD_PER_USD = 1.6;
/** About A$100 a month. Google's own A$100 monthly cap on the paid project is the backstop. */
export const DAILY_PAID_LIMIT_AUD = 3.2;
/** A single edition may use at most an eighth of the day's limit, so even a lost spend record can't run away. */
const RUN_PAID_LIMIT_AUD = DAILY_PAID_LIMIT_AUD / 8;
const MAX_OUTPUT_TOKENS = 4096;

/** With photos (up to 6 minutes) and feeds, an edition stays well inside the workflow's 30-minute limit. */
const RUN_SECONDS = 480;
/** A summary normally comes back in 5 to 15 seconds; a call hanging longer is usually an overloaded model, so move on. */
const CALL_TIMEOUT_MS = 45_000;
const MAX_STORIES_PER_RUN = 150;
/**
 * Off the front page, a story is only written (or rewritten) while it is still news: a major outlet's homepage carries
 * it now, or a report came in within this many hours. What built up while nothing could be written falls away
 * quietly rather than being caught up on (owner, 11 Nov 2026); a summary it already has stays.
 */
const CURRENT_HOURS = 6;
/** Full articles read per story, at most; only the paid model sees them (the free tier gets descriptions only). */
const MAX_ARTICLES = 3;
/** Stories written at the same time; each works through the models on its own, within the shared per-minute gaps. */
const WORKERS = 4;

export interface SummaryCounts {
  written: number;
  kept: number;
  failed: number;
  free: number;
  paid: number;
  /** New write-ups that used full articles. */
  fromArticles: number;
  paidAud: number;
  dayAud: number;
  waiting: number;
  /** How long the longest-waiting story has waited, in hours. */
  oldestWaitHours: number;
}

const dayIn = (timeZone: string, d: Date) => d.toLocaleDateString("en-CA", { timeZone });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function loadState(file: string, now: Date): Promise<State> {
  let state: State = { version: STATE_VERSION, writeups: {}, spend: { day: "", aud: 0 }, exhausted: {} };
  try {
    const saved = JSON.parse(await readFile(file, "utf8")) as State;
    if (saved.version === STATE_VERSION) state = saved;
  } catch {
    // first run or unreadable file: start empty
  }
  for (const [id, w] of Object.entries(state.writeups)) if (now.getTime() - Date.parse(w.seen ?? w.written) > KEEP_DAYS * 86_400_000) delete state.writeups[id];
  state.pending ??= {};
  const today = dayIn("Australia/Perth", now);
  if (state.spend.day !== today) state.spend = { day: today, aud: 0 };
  const pacific = dayIn("America/Los_Angeles", now);
  for (const [model, day] of Object.entries(state.exhausted)) if (day !== pacific) delete state.exhausted[model];
  return state;
}

/**
 * Stories the model may summarise: at least two usable reports, or one usable report that says enough to write from
 * (a story only one outlet has covered, or one where the others don't allow AI use).
 */
export function summarisable(story: Story): SourceBlock[] | null {
  const blocks = selectSources(story.items);
  if (ownerCount(blocks) >= MIN_SOURCES) return blocks;
  return blocks.reduce((n, b) => n + b.text.length, 0) >= SINGLE_MIN_CHARS ? blocks : null;
}

/** A write-up from before FORMAT 4 that a reader can't follow: one or two sentences where the reports now hold twice that, or an opening that points back. */
function needsFuller(summary: StorySummary, target: number): boolean {
  const sentences = summary.summary;
  return (sentences.length <= 2 && target >= 2 * sentences.length) || POINTS_BACK.test(sentences[0]?.text ?? "");
}

function needsWriting(prev: StoryWriteup | undefined, story: Story, blocks: SourceBlock[], mode: LegalMode, now: Date): boolean {
  if (!prev) return true;
  const hoursSince = (now.getTime() - Date.parse(prev.written)) / 3_600_000;
  if (!prev.summary) return (prev.checks ?? 1) < CHECKS || ((prev.failures ?? 1) < MAX_FAILURES && hoursSince >= RETRY_GAP_HOURS);
  if ((prev.failures ?? 0) >= MAX_FAILURES) return false;
  // Written from one outlet and now covered by more: rewrite once as a comparison.
  if (prev.owners.length < MIN_SOURCES && ownerCount(blocks) >= MIN_SOURCES) return true;
  // Written in the old short format when the reports support a fuller account: rewrite once, longer.
  if ((prev.format ?? 1) < REWRITE_FORMAT && prev.summary.summary.length < summarySentences(blocks, mode) - 1) return true;
  if ((prev.format ?? 1) < 4 && needsFuller(prev.summary, summarySentences(blocks, mode))) return true;
  if ((prev.naming ?? 0) < NAMING) {
    const named = [...namedByOutlets(blocks, mode).keys()];
    if (named.length && !named.some((s) => prev.summary!.headline.toLowerCase().includes(s))) return true;
  }
  const used = new Set(prev.owners);
  const fresh = new Set(blocks.map((b) => b.item.source.owner_group).filter((o) => !used.has(o)));
  return fresh.size >= REWRITE_NEW_OWNERS && now.getTime() - Date.parse(prev.written) >= REWRITE_GAP_HOURS * 3_600_000;
}

function costAud(model: string, promptTokens: number, outputTokens: number): number {
  const [input, output] = PAID_PRICES[model]!;
  return ((promptTokens * input + outputTokens * output) / 1_000_000) * AUD_PER_USD;
}

/**
 * Writes AI summaries for the edition's stories (step 2.1). Free models first, best one with requests left today;
 * every answer must pass the support check (validate.ts) or the next model tries. The paid key is the last resort, for
 * front-page stories with no summary only, within a daily limit enforced here. Other stories wait (`pending`) until a
 * free model has room; until then they keep their summary, or show headlines only.
 */
export async function summariseStories(stories: Story[], important: Set<string>, stateFile: string, now: Date): Promise<{ writeups: Map<string, StoryWriteup>; counts: SummaryCounts; mixed: string[][] }> {
  const state = await loadState(stateFile, now);
  const pacific = dayIn("America/Los_Angeles", now);
  // `||`, not `??`: the workflow passes an unset repository variable as "", which once silently disabled the paid key.
  const paidModel = process.env.SUMMARY_PAID_MODEL || DEFAULT_PAID_MODEL;
  const paidReady = Boolean(process.env.GEMINI_PAID_API_KEY) && paidModel in PAID_PRICES;
  const counts: SummaryCounts = { written: 0, kept: 0, failed: 0, free: 0, paid: 0, fromArticles: 0, paidAud: 0, dayAud: 0, waiting: 0, oldestWaitHours: 0 };
  const pending = state.pending!;
  // Saved after every story as well as at the end, so a run that is stopped part-way keeps what it wrote and paid for.
  const save = async () => {
    counts.dayAud = state.spend.aud;
    await saveState(stateFile, state);
  };
  const lastCall = new Map<string, number>();
  const deadline = Date.now() + RUN_SECONDS * 1000;

  /** Models that were busy or rate-limited: skipped for a minute rather than waited for. */
  const cooling = new Map<string, number>();

  const call = async (model: string, paid: boolean, prompt: string, thinking: "minimal" | "low" = "low"): Promise<ModelReply> => {
    // Book the slot before waiting, so parallel workers don't both take it.
    const gap = paid ? PAID_GAP_MS : MIN_GAP_MS[model.includes("lite") ? "lite" : "flash"]!;
    const key = paid ? `paid:${model}` : model;
    const slot = Math.max(Date.now(), (lastCall.get(key) ?? 0) + gap);
    lastCall.set(key, slot);
    if (slot > Date.now()) await sleep(slot - Date.now());
    return geminiJson(model, SYSTEM_PROMPT, prompt, undefined, { keyEnv: paid ? "GEMINI_PAID_API_KEY" : "GEMINI_API_KEY", retries: 0, maxOutputTokens: MAX_OUTPUT_TOKENS, timeoutMs: CALL_TIMEOUT_MS, thinking });
  };

  /**
   * One model, up to two tries: the second is told which checks the first answer failed. `answered` is false when
   * the model never replied (busy, out of requests, over the spending limit), so the story is retried next hour.
   */
  const attempt = async (model: string, paid: boolean, blocks: SourceBlock[], headlines: string[], mode: LegalMode): Promise<{ summary: StorySummary | null; answered: boolean; errors: string[] }> => {
    let prompt = userPrompt(blocks, mode);
    let answered = false;
    let errors: string[] = [];
    // A model that thought until it ran out of room gets the retry with minimal thinking.
    let thinking: "minimal" | "low" = "low";
    for (let n = 0; n < 2; n++) {
      let reply: ModelReply;
      if (paid) {
        // Reserve the worst case before calling, so parallel calls can't overshoot the limits together.
        const worst = costAud(model, Math.ceil(prompt.length / 3) + 1500, MAX_OUTPUT_TOKENS);
        if (state.spend.aud + worst > DAILY_PAID_LIMIT_AUD || counts.paidAud + worst > RUN_PAID_LIMIT_AUD) return { summary: null, answered, errors };
        state.spend.aud += worst;
        counts.paidAud += worst;
        try {
          reply = await call(model, paid, prompt, thinking);
        } finally {
          state.spend.aud -= worst;
          counts.paidAud -= worst;
        }
        const aud = costAud(model, reply.promptTokens, reply.outputTokens);
        state.spend.aud += aud;
        counts.paidAud += aud;
      } else reply = await call(model, paid, prompt, thinking);
      answered = true;
      const result = reply.json === null ? null : validateSummary(reply.json, blocks, headlines, mode);
      if (result?.summary) return { summary: result.summary, answered, errors: [] };
      if (reply.finish === "MAX_TOKENS") thinking = "minimal";
      errors = result?.errors ?? [`reply was not valid JSON (${reply.finish ?? "no finish reason"})`];
      prompt = `${userPrompt(blocks, mode)}\n\nYour previous answer failed these checks; fix them and return the full JSON again:\n- ${errors.slice(0, 8).join("\n- ")}`;
    }
    return { summary: null, answered, errors };
  };

  const writeups = new Map<string, StoryWriteup>();
  /** Report keys of stories the writer said were mixed: kept apart from the next edition (`apart.ts`). */
  const mixed: string[][] = [];
  const queue: { story: Story; blocks: SourceBlock[] }[] = [];
  // The front page first, then what the major outlets are leading with.
  const ordered = [...stories.filter((s) => important.has(s.id)), ...stories.filter((s) => !important.has(s.id)).sort((a, b) => b.lead - a.lead)];
  const current = (s: Story) => important.has(s.id) || s.front > 0 || now.getTime() - s.last.getTime() <= CURRENT_HOURS * 3_600_000;
  for (const story of ordered) {
    const blocks = summarisable(story);
    if (!blocks) continue;
    const old = state.writeups[story.id];
    if (old && drifted(old, story)) delete state.writeups[story.id];
    const prev = state.writeups[story.id];
    // Single-outlet stories are written only to fill front-page slots; earlier ones are kept for the section pages.
    if (story.independent < 2 && !prev && !important.has(story.id)) continue;
    const mode = legalMode(story.items);
    if (prev?.summary && saysMixed(prev.summary, story.items.map((i) => i.title))) {
      delete state.writeups[story.id];
      mixed.push(story.items.map((i) => i.key));
      continue;
    }
    if (prev?.summary && !stillValid(prev, mode)) delete state.writeups[story.id];
    const written = state.writeups[story.id];
    if (written) written.seen = now.toISOString();
    if (current(story) && needsWriting(written, story, blocks, mode, now)) queue.push({ story, blocks });
    else {
      delete pending[story.id];
      if (written?.summary) {
        writeups.set(story.id, written);
        counts.kept++;
      }
    }
  }
  // Waiting stories no longer shown have dropped out of the edition.
  const shown = new Set(stories.map((s) => s.id));
  for (const id of Object.keys(pending)) if (!shown.has(id)) delete pending[id];

  const later = (story: Story) => {
    counts.waiting++;
    pending[story.id] ??= now.toISOString();
    const prev = state.writeups[story.id];
    if (prev?.summary) writeups.set(story.id, prev);
  };

  const write = async ({ story, blocks }: { story: Story; blocks: SourceBlock[] }, worker: number): Promise<void> => {
    const headlines = story.items.map((i) => i.title);
    const mode = legalMode(story.items);
    // Each worker starts on a different Flash-Lite model, so both models' per-minute allowances are used.
    const lite = worker % 2 === 0 ? FREE_LITE : [...FREE_LITE].reverse();
    // Top stories get the better Flash models first; the rest use whatever Flash allowance is left once Flash-Lite runs out.
    const ladder = important.has(story.id) ? [...FREE_FLASH, ...lite] : [...lite, ...FREE_FLASH];
    // Every free model paused: wait for the first to come back rather than skip the story.
    for (;;) {
      const open = ladder.filter((m) => !state.exhausted[m]).map((m) => cooling.get(m) ?? 0);
      const soonest = Math.min(...open);
      if (open.length === 0 || soonest <= Date.now() || soonest > deadline) break;
      await sleep(soonest - Date.now());
    }
    let summary: StorySummary | null = null;
    let answered = false;
    let used = "";
    let paid = false;
    let articles = 0;
    let paidTried = false;
    const why: string[] = [];
    const note = (model: string, errors: string[]) => {
      if (errors.length) why.push(`${model}: ${errors.slice(0, 3).join("; ")}`);
    };
    // Paid writing is only for front-page stories with no summary yet (owner, 11 Nov 2026); everything else, including
    // rewrites, waits for the free allowance, which resets at 4 or 5 pm Perth.
    const mayPay = paidReady && important.has(story.id) && !state.writeups[story.id]?.summary;
    // Sources whose terms allow it: the paid model writes from their full articles (read in memory, never stored).
    if (mayPay && state.spend.aud < DAILY_PAID_LIMIT_AUD && blocks.some((b) => b.item.source.full_text_allowed)) {
      const texts = new Map<string, string>();
      for (const b of blocks.filter((b) => b.item.source.full_text_allowed).slice(0, MAX_ARTICLES)) {
        const text = await fetchArticle(b.item);
        if (text && text.length > b.text.length) texts.set(b.id, text);
      }
      if (texts.size) {
        const research = blocks.map((b) => ({ ...b, text: texts.get(b.id) ?? b.text }));
        paidTried = true;
        try {
          const r = await attempt(paidModel, true, research, headlines, mode);
          summary = r.summary;
          answered ||= r.answered;
          note(`${paidModel} (paid, articles)`, r.errors);
        } catch (err) {
          console.log(`Paid summary from articles failed for ${story.id}: ${err instanceof Error ? err.message : err}`);
        }
        if (summary) [used, paid, articles] = [paidModel, true, texts.size];
      }
    }
    for (const model of summary ? [] : ladder) {
      if (state.exhausted[model] || (cooling.get(model) ?? 0) > Date.now()) continue;
      try {
        const r = await attempt(model, false, blocks, headlines, mode);
        summary = r.summary;
        answered ||= r.answered;
        note(model, r.errors);
      } catch (err) {
        if (err instanceof GeminiDailyQuotaError) state.exhausted[model] = pacific;
        else {
          cooling.set(model, Date.now() + COOL_MS);
          console.log(`Summary model ${model} paused for a minute: ${err instanceof Error ? err.message : err}`);
        }
      }
      if (summary) {
        used = model;
        break;
      }
    }
    if (!summary && mayPay && !paidTried) {
      try {
        const r = await attempt(paidModel, true, blocks, headlines, mode);
        summary = r.summary;
        answered ||= r.answered;
        note(`${paidModel} (paid)`, r.errors);
      } catch (err) {
        console.log(`Paid summary failed for ${story.id}: ${err instanceof Error ? err.message : err}`);
      }
      if (summary) [used, paid] = [paidModel, true];
    }
    if (!summary && !answered) return later(story);
    delete pending[story.id];
    if (summary && saysMixed(summary, story.items.map((i) => i.title))) {
      console.log(`Mixed story ${story.id} "${story.headline.title}": the writer said "${summary.headline}"; not shown, reports kept apart.`);
      delete state.writeups[story.id];
      mixed.push(story.items.map((i) => i.key));
      return;
    }
    if (!summary) console.log(`Summary failed checks for ${story.id} "${story.headline.title}" (${mode}): ${why.join(" | ").slice(0, 600)}`);
    const prev = state.writeups[story.id];
    if (!summary && prev?.summary) {
      // A failed rewrite keeps the summary we have.
      prev.failures = (prev.failures ?? 0) + 1;
      writeups.set(story.id, prev);
      counts.failed++;
      return;
    }
    const writeup: StoryWriteup = {
      summary,
      sources: Object.fromEntries(blocks.map((b) => [b.id, { name: b.item.source.name, url: b.item.url }])),
      owners: [...new Set(blocks.map((b) => b.item.source.owner_group))],
      model: used,
      paid,
      written: now.toISOString(),
      ...(summary ? {} : { failures: ((prev?.checks ?? 1) < CHECKS ? 0 : (prev?.failures ?? 0)) + 1, checks: CHECKS }),
      ...(mode === "careful" ? { legalRules: LEGAL_RULES } : mode === "brief" ? { brief: true } : {}),
      format: FORMAT,
      naming: NAMING,
      ...(articles ? { articles } : {}),
    };
    state.writeups[story.id] = writeup;
    if (summary) {
      writeups.set(story.id, writeup);
      counts.written++;
      counts[paid ? "paid" : "free"]++;
      if (articles) counts.fromArticles++;
    } else counts.failed++;
  };

  let next = 0;
  let taken = 0;
  const freeLeft = () => [...FREE_LITE, ...FREE_FLASH].some((m) => !state.exhausted[m]);
  const worker = async (n: number) => {
    while (next < queue.length) {
      const job = queue[next++]!;
      if (!freeLeft() && (state.writeups[job.story.id]?.summary || !important.has(job.story.id))) later(job.story);
      else if (++taken > MAX_STORIES_PER_RUN || Date.now() > deadline) later(job.story);
      else {
        await write(job, n);
        saving = saving.then(save);
      }
    }
  };
  let saving = Promise.resolve();
  await Promise.all(Array.from({ length: WORKERS }, (_, n) => worker(n)));
  await saving;

  const waits = Object.values(pending).map((since) => (now.getTime() - Date.parse(since)) / 3_600_000);
  counts.oldestWaitHours = waits.length ? Math.max(...waits) : 0;
  await save();
  return { writeups, counts, mixed };
}
