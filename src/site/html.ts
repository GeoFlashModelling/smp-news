import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { LocalSection, Section } from "../config/sources.js";

/** Changes whenever the stylesheet or script does, so browsers fetch the new one instead of a cached copy. */
const ASSET_VERSION = createHash("sha256")
  .update(readFileSync(new URL("../../assets/site.css", import.meta.url)))
  .update(readFileSync(new URL("../../assets/site.js", import.meta.url)))
  .digest("hex")
  .slice(0, 10);

export const SITE_NAME = "S.M.P. News";
export const SITE_HOST = "thesmpnews.com";
export const CORRECTIONS_EMAIL = `corrections@${SITE_HOST}`;
export const TIME_ZONE = "Australia/Perth";
/** AI summaries are switched on with SUMMARIES=on (a GitHub repository variable); the site's wording follows. */
export const SUMMARIES_ON = process.env.SUMMARIES === "on";

export const SECTION_LABELS: Record<Section, string> = {
  "local-wa": "Local WA",
  "local-nsw": "Local NSW",
  "local-vic": "Local VIC",
  "local-qld": "Local QLD",
  "local-sa": "Local SA",
  "local-tas": "Local TAS",
  "local-act": "Local ACT",
  "local-nt": "Local NT",
  australia: "Australia",
  "new-zealand": "New Zealand",
  politics: "Politics",
  world: "World",
  mining: "Mining & Resources",
  "science-tech": "Science & Space",
  tech: "AI, Tech & Gadgets",
  gaming: "Gaming",
  sport: "Sport",
  entertainment: "Entertainment",
  "feel-good": "Feel Good",
};

/**
 * Menu and front-page order: local first, then Australia, New Zealand, the world, then the rest. "local-wa" stands
 * for the reader's own state: site.js points the menu link and the front page's local block at it.
 */
export const NAV_ORDER: readonly Section[] = ["local-wa", "australia", "new-zealand", "world", "politics", "mining", "science-tech", "tech", "gaming", "sport", "entertainment", "feel-good"];

/**
 * States and territories, with the browser time zones that pick each one (owner, 5–6 Nov 2026). Canberra readers'
 * devices report Sydney time, so ACT is chosen by hand; Broken Hill keeps Adelaide time but is in NSW.
 */
export const STATES: readonly { section: LocalSection; code: string; name: string; zones: readonly string[] }[] = [
  { section: "local-wa", code: "WA", name: "Western Australia", zones: ["Australia/Perth", "Australia/West", "Australia/Eucla"] },
  { section: "local-nsw", code: "NSW", name: "New South Wales", zones: ["Australia/Sydney", "Australia/NSW", "Australia/Canberra", "Australia/ACT", "Australia/Broken_Hill", "Australia/Yancowinna", "Australia/Lord_Howe", "Australia/LHI"] },
  { section: "local-vic", code: "VIC", name: "Victoria", zones: ["Australia/Melbourne", "Australia/Victoria"] },
  { section: "local-qld", code: "QLD", name: "Queensland", zones: ["Australia/Brisbane", "Australia/Queensland", "Australia/Lindeman"] },
  { section: "local-sa", code: "SA", name: "South Australia", zones: ["Australia/Adelaide", "Australia/South"] },
  { section: "local-tas", code: "TAS", name: "Tasmania", zones: ["Australia/Hobart", "Australia/Tasmania", "Australia/Currie"] },
  { section: "local-act", code: "ACT", name: "the ACT", zones: [] },
  { section: "local-nt", code: "NT", name: "the Northern Territory", zones: ["Australia/Darwin", "Australia/North"] },
];

/** The reader's state, for local news: hidden until site.js shows it (without scripts the site shows WA). */
function localLine(): string {
  const options = STATES.map((s) => `<option value="${s.section}" data-tz="${s.zones.join(" ")}" data-name="${esc(s.name)}">${s.code}</option>`).join("");
  return `<div class="local-line" data-local-line hidden><div class="wrap">Showing local news for <strong data-local-name>Western Australia</strong> · <label>Change <select data-local-select aria-label="Your state or territory">${options}</select></label> <button type="button" class="local-geo" data-local-geo hidden>Use my location</button> <span class="local-msg" data-local-msg aria-live="polite"></span></div></div>`;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escapes text for HTML content and attribute values. Every piece of feed text goes through this. */
export function esc(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

const dateTime = new Intl.DateTimeFormat("en-AU", { timeZone: TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });

/** "7 Nov, 8:15 pm AWST", in a <time> element that a small script turns into "3 h ago". */
export function timeTag(d: Date): string {
  const text = `${dateTime.format(d).replace(/\s?([ap])\.?m\.?$/i, " $1m")} AWST`;
  return `<time datetime="${d.toISOString()}" data-rel>${esc(text)}</time>`;
}

export function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`;
}

export interface PageOptions {
  title: string;
  description: string;
  /** Path depth from the site root, for relative asset links: "" at root, "../../" for /story/x/. */
  root: string;
  active?: Section | "about" | "weather" | "quiz";
  body: string;
  updated: Date;
}

export function page(o: PageOptions): string {
  const current = (s: Section) => (o.active === s || (s === "local-wa" && typeof o.active === "string" && o.active.startsWith("local-")) ? ' aria-current="page"' : "");
  const nav = NAV_ORDER.map((s) => `<a href="${o.root}${s}/"${current(s)}${s === "local-wa" ? " data-local-nav" : ""}>${esc(SECTION_LABELS[s])}</a>`).join("");
  const extra = (
    [
      ["weather", "Weather"],
      ["quiz", "Quiz"],
    ] as const
  )
    .map(([path, label]) => `<a href="${o.root}${path}/"${o.active === path ? ' aria-current="page"' : ""}>${label}</a>`)
    .join("");
  return `<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(o.title)}</title>
<meta name="description" content="${esc(o.description)}">
<meta name="theme-color" content="#162939">
<link rel="icon" href="${o.root}assets/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="${o.root}assets/icon-512.png">
<link rel="manifest" href="${o.root}manifest.webmanifest">
<link rel="stylesheet" href="${o.root}assets/site.css?v=${ASSET_VERSION}">
</head>
<body>
<a class="skip" href="#main">Skip to stories</a>
<header class="masthead">
  <div class="wrap mast-row">
    <a class="brand" href="${o.root}" aria-label="${SITE_NAME} home"><img src="${o.root}assets/smp-news-logo.svg" alt="The SMP News" width="222" height="52"></a>
    <p class="tagline"><strong>Our Country, Our Stories.</strong> <span>No Agenda.</span></p>
    <a class="how" href="${o.root}about/"${o.active === "about" ? ' aria-current="page"' : ""}>How this works</a>
  </div>
  <nav class="sections" aria-label="Sections"><div class="wrap">${nav}${extra}</div></nav>
</header>
${localLine()}
<div class="preview" role="note"><div class="wrap"><strong>Preview edition.</strong> Stories are grouped automatically from <a href="${o.root}about/">free news sources</a>. ${SUMMARIES_ON ? "Summaries are written by AI from those sources and checked automatically; open a story to compare every side." : "Written summaries of what every side reports are coming soon; for now you can see who covered each story and read it from several sides."}</div></div>
<main id="main" class="wrap">
${o.body}
</main>
<footer class="foot">
  <div class="wrap">
    <p><img src="${o.root}assets/smp-wordmark.svg" alt="" width="70" height="17"> A product of S.M.P. · <a href="${o.root}about/">How this works</a> · <a href="${o.root}about/#corrections">Corrections</a></p>
    <p class="small">Edition updated ${timeTag(o.updated)}. Headlines and links belong to their publishers; we link to every source.</p>
  </div>
</footer>
<script src="${o.root}assets/site.js?v=${ASSET_VERSION}" defer></script>
</body>
</html>
`;
}
