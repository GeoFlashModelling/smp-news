/**
 * Private picture desk for desk.thesmpnews.com.
 * Cloudflare Access asks for admin@thesmpnews.com and emails a code. This worker checks that login,
 * then saves the marked pictures and, for Replace now, starts one edition.
 */
import { FLAGS_ABOUT, FLAGS_PATH, allowedEmail, mergeFlags, storiesFromHtml, takeFlags, utf8Base64, utf8FromBase64 } from "./flags.js";

export const DESK_HOST = "desk.thesmpnews.com";
const SITE = "https://thesmpnews.com";
const REPO = "https://api.github.com/repos/GeoFlashModelling/smp-news";
const WORKFLOWS = `${REPO}/actions/workflows`;

let certs = { at: 0, keys: [] };

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

function b64url(text) {
  const pad = text.length % 4 === 0 ? "" : "=".repeat(4 - (text.length % 4));
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function accessKeys(team) {
  if (Date.now() - certs.at < 60 * 60 * 1000 && certs.keys.length) return certs.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) return [];
  const body = await res.json();
  certs = { at: Date.now(), keys: Array.isArray(body.keys) ? body.keys : [] };
  return certs.keys;
}

/** The login Cloudflare Access attached to this request. Missing or wrong means the desk stays shut. */
export async function accessAllowed(request, env) {
  const team = env.ACCESS_TEAM;
  const aud = env.ACCESS_AUD;
  const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!team || !aud || !jwt) return false;
  const [head, payload, sig] = jwt.split(".");
  if (!head || !payload || !sig) return false;
  let header;
  let claims;
  try {
    header = JSON.parse(new TextDecoder().decode(b64url(head)));
    claims = JSON.parse(new TextDecoder().decode(b64url(payload)));
  } catch {
    return false;
  }
  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (header.alg !== "RS256" || claims.iss !== `https://${team}` || !audiences.includes(aud)) return false;
  if (typeof claims.exp !== "number" || claims.exp < now - 60) return false;
  if (!allowedEmail(claims.email)) return false;
  const jwk = (await accessKeys(team)).find((key) => key.kid === header.kid);
  if (!jwk) return false;
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256" }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(sig), new TextEncoder().encode(`${head}.${payload}`));
}

async function loadStories() {
  const review = await fetch(`${SITE}/review.json`, { cf: { cacheTtl: 0 } });
  if (review.ok) {
    const data = await review.json();
    if (Array.isArray(data.stories) && data.stories.length) return { updated: typeof data.updated === "string" ? data.updated : "", stories: data.stories };
  }
  const home = await fetch(`${SITE}/`, { cf: { cacheTtl: 0 } });
  if (!home.ok) return { updated: "", stories: [] };
  return { updated: "", stories: storiesFromHtml(await home.text()) };
}

function esc(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function page(data) {
  const rows = data.stories
    .filter((story) => story && typeof story.id === "string" && typeof story.src === "string" && story.src.startsWith("https://"))
    .map(
      (story) => `<label class="card">
  <input type="checkbox" data-story="${esc(story.id)}" data-file="${esc(story.src)}" data-title="${esc(story.title || "")}" data-section="${esc(story.section || "")}" data-subject="${esc(story.subject || "")}">
  <img src="${esc(story.src)}" alt="">
  <span><small>${esc(story.section || "Story")}</small>${esc(story.title || story.subject || "Untitled")}</span>
</label>`,
    )
    .join("");
  const when = data.updated ? `Live edition ${esc(data.updated.slice(0, 16).replace("T", " "))} UTC` : "Pictures currently on the site";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Picture desk</title>
<style>
  :root { color-scheme: dark; --bg: #0b1620; --surface: #13232f; --line: #24394a; --text: #eaf0f4; --muted: #a7b6c2; --gold: #d9c08a; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 17px/1.4 system-ui, sans-serif; background: var(--bg); color: var(--text); }
  header { padding: 1rem 1rem 0.5rem; }
  h1 { font: 1.4rem/1.2 Georgia, serif; margin: 0 0 0.25rem; }
  p { color: var(--muted); margin: 0; }
  main { display: grid; gap: 0.75rem; padding: 0.75rem 1rem 8rem; }
  .card { position: relative; display: grid; grid-template-columns: 7.5rem 1fr; gap: 0.75rem; align-items: center; background: var(--surface); border: 2px solid var(--line); border-radius: 12px; padding: 0.5rem; }
  .card:has(input:checked) { border-color: var(--gold); }
  input { width: 1.4rem; height: 1.4rem; position: absolute; opacity: 0; }
  img { width: 7.5rem; height: 4.5rem; object-fit: cover; border-radius: 8px; background: #000; }
  small { display: block; color: var(--gold); font-size: 0.75rem; letter-spacing: 0.04em; text-transform: uppercase; }
  footer { position: fixed; left: 0; right: 0; bottom: 0; display: grid; gap: 0.5rem; padding: 0.75rem 1rem calc(0.75rem + env(safe-area-inset-bottom)); background: #162939; border-top: 1px solid var(--line); }
  button { font: 1rem/1.2 system-ui, sans-serif; min-height: 3rem; border: 0; border-radius: 10px; background: var(--gold); color: #1b2229; }
  button.now { background: #e06a5a; color: #1b0d0c; }
  button:disabled { opacity: 0.45; }
  #note { min-height: 1.2rem; color: var(--text); }
  .empty { padding: 1rem; }
</style>
</head>
<body>
<header>
  <h1>Picture desk</h1>
  <p>${when}. Mark one or many, then press GO. Nothing is sent until you do.</p>
</header>
<main>
  ${rows || '<p class="empty">No pictures to show yet.</p>'}
</main>
<footer>
  <p id="note"></p>
  <button type="button" id="next" disabled>GO — next edition</button>
  <button type="button" class="now" id="now" disabled>GO — replace now</button>
</footer>
<script>
const note = document.querySelector("#note");
const boxes = [...document.querySelectorAll("input[type=checkbox]")];
const next = document.querySelector("#next");
const now = document.querySelector("#now");
function marked() {
  return boxes.filter((box) => box.checked).map((box) => ({ story: box.dataset.story, file: box.dataset.file, title: box.dataset.title || "", section: box.dataset.section || "", subject: box.dataset.subject || "" }));
}
function refresh() {
  const n = marked().length;
  next.disabled = now.disabled = n === 0;
  note.textContent = n ? n + " marked" : "";
}
boxes.forEach((box) => box.addEventListener("change", refresh));
async function send(when) {
  const flags = marked();
  if (!flags.length) return;
  if (when === "now" && !confirm("Rebuild the site now and replace " + flags.length + " picture" + (flags.length === 1 ? "" : "s") + "?")) return;
  next.disabled = now.disabled = true;
  note.textContent = "Sending…";
  try {
    const res = await fetch("/go", { method: "POST", headers: { "content-type": "application/json", "x-smp-desk": "1" }, body: JSON.stringify({ when, flags }) });
    const body = await res.json();
    note.textContent = body.message || (res.ok ? "Sent." : "The desk could not save that.");
    if (res.ok) boxes.forEach((box) => { box.checked = false; });
  } catch {
    note.textContent = "The desk could not be reached.";
  }
  refresh();
}
next.addEventListener("click", () => send("next"));
now.addEventListener("click", () => send("now"));
</script>
</body>
</html>`;
}

function githubHeaders(token) {
  return {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "content-type": "application/json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "smp-news-desk",
  };
}

async function saveFlags(token, incoming) {
  const url = `${REPO}/contents/${FLAGS_PATH}`;
  const headers = githubHeaders(token);
  const got = await fetch(url, { headers });
  let current = { about: FLAGS_ABOUT, flags: [] };
  let sha;
  if (got.status === 404) {
    // first save creates the file
  } else if (!got.ok) {
    return { error: got.status === 403 ? "The desk key cannot read the flag list yet." : `GitHub refused the flag list (${got.status}).` };
  } else {
    const body = await got.json();
    sha = body.sha;
    try {
      current = JSON.parse(utf8FromBase64(body.content ?? ""));
    } catch {
      current = { about: FLAGS_ABOUT, flags: [] };
    }
  }
  const next = mergeFlags(current, incoming);
  const put = await fetch(url, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      message: "Flag pictures from the desk",
      content: utf8Base64(`${JSON.stringify(next, null, 2)}\n`),
      branch: "main",
      ...(sha ? { sha } : {}),
    }),
  });
  if (put.ok) return { saved: next.flags.length };
  return { error: put.status === 403 ? "The desk key cannot save flags yet. It needs contents write on smp-news." : `GitHub refused the save (${put.status}).` };
}

async function startEdition(token) {
  const res = await fetch(`${WORKFLOWS}/edition.yml/dispatches`, {
    method: "POST",
    headers: githubHeaders(token),
    body: JSON.stringify({ ref: "main" }),
  });
  if (res.ok) return { started: true };
  return { error: res.status === 403 ? "The desk key cannot start an edition yet. It needs Actions write on smp-news." : `GitHub refused to start the edition (${res.status}).` };
}

export async function handleDesk(request, env) {
  const url = new URL(request.url);
  if (!(await accessAllowed(request, env))) return new Response("Sign in required.", { status: 403 });
  if (request.method === "GET" && (url.pathname === "/" || url.pathname === "")) {
    const data = await loadStories();
    return new Response(page(data), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
  }
  if (request.method === "POST" && url.pathname === "/go") {
    if (request.headers.get("x-smp-desk") !== "1") return json({ message: "Open the picture desk and press GO there." }, 400);
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ message: "The marks could not be read." }, 400);
    }
    const taken = takeFlags(body);
    if (taken.error) return json({ message: taken.error }, 400);
    if (!env.DESK_TOKEN) return json({ message: "The desk key is not set yet." }, 503);
    const saved = await saveFlags(env.DESK_TOKEN, taken.flags);
    if (saved.error) return json({ message: saved.error }, 502);
    if (taken.when === "next") {
      return json({ message: `${taken.flags.length} picture${taken.flags.length === 1 ? "" : "s"} will be replaced on the next edition.` });
    }
    const started = await startEdition(env.DESK_TOKEN);
    if (started.error) return json({ message: `The pictures are saved. ${started.error}` }, 502);
    return json({ message: `${taken.flags.length} picture${taken.flags.length === 1 ? "" : "s"} saved. A new edition has started. If one is already running, this one follows it.` });
  }
  return new Response("Not found", { status: 404 });
}
