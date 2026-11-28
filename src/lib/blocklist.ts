import { readFile } from "node:fs/promises";
import { canonicalUrl, type Item } from "./normalise.js";

const BLOCKLIST_PATH = new URL("../../config/blocklist.json", import.meta.url);

export interface Blocklist {
  urls: string[];
  phrases: string[];
}

export async function loadBlocklist(): Promise<Blocklist> {
  const raw = JSON.parse(await readFile(BLOCKLIST_PATH, "utf8")) as Partial<Blocklist>;
  if (!Array.isArray(raw.urls) || !Array.isArray(raw.phrases)) throw new Error("config/blocklist.json needs `urls` and `phrases` arrays");
  return { urls: raw.urls.map(String), phrases: raw.phrases.map(String) };
}

const SHOPPING =
  /\bsave (up to )?((\$|£|€|a\$)\d|\d+%)|\d+% off\b|(\$|£|€)\d[\d,.]* off\b|\b(lowest|best|record[- ]low) price|\bprice (drop|plunge)s?\b|\b(coupon|promo code|discount code|voucher code)s?\b|\bbest [\w\s'-]{0,40}\b(gifts|deals)\b|\b(black friday|cyber monday|prime day|boxing day)\b[^.]*\b(deals?|sales?)\b|\bdeals? of the (day|week)\b|\b(now|is|are) on sale\b/i;

const PUZZLE = /\b(crosswords?|sudoku|wordle)\b/i;
const SPONSORED = /\/(sponsored|sponsored-content|partner-content|advertorial)\//i;

/**
 * Players' guides from the gaming outlets ("Grand Theft Auto 6 complete walkthrough hub", "All Snapmatic Animal
 * locations in GTA 6", "WoW Forever Razorfen Downs quests guide"): four outlets' guides to one game joined as a story
 * on 28 Nov 2026. Only for gaming feeds: "guide" and "locations" are news words elsewhere.
 */
const GAME_GUIDE =
  /\b(walkthrough|guides?|tier list|cheats?|all [\w\s'’:-]{1,60} locations|where to (find|get|buy)|how to (get|unlock|beat|find|complete|farm|solve|start|play|fix|catch|craft|build|steal|earn|defeat|evolve|upgrade|access|change|reset|use|make|join|romance|recruit|level up)|best (builds?|loadouts?|settings|classes|weapons|decks?)|codes? \((\w+ )?20\d\d\)|codes? for \w+ 20\d\d|answers? (today|for)|ending explained)\b|^site news\b/i;

/** Shopping posts (discounts, gift guides, coupon codes), puzzles, players' guides and paid content that feeds mix in with news. */
function isNotNews(item: Item): boolean {
  return SHOPPING.test(item.title) || PUZZLE.test(item.title) || SPONSORED.test(item.url) || (item.sections.includes("gaming") && GAME_GUIDE.test(item.title));
}

/** Items not matched by the takedown list, and not shopping posts, puzzles or sponsored content. */
export function applyBlocklist(items: Item[], list: Blocklist): Item[] {
  const urls = new Set(list.urls.map((u) => canonicalUrl(u) ?? u));
  const phrases = list.phrases.map((p) => p.toLowerCase().trim()).filter(Boolean);
  return items.filter((i) => !urls.has(i.key) && !phrases.some((p) => i.title.toLowerCase().includes(p)) && !isNotNews(i));
}
