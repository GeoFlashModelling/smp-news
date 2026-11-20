/** Picture-desk rules shared with the edition: the same file name, whether it is a thumbnail or the full size. */

export const FLAGS_PATH = "flags/photo-flags.json";
export const FLAGS_ABOUT =
  "Pictures to drop. Each entry in flags is a story id and the file address, written by the picture desk. Saving this file does not start an edition. Replace now starts one after the save. notes keeps each flag, with the headline and what the picture actually shows, for later review. The edition does not read notes when it chooses a picture.";
export const MAX_FLAGS = 40;
const NOTE_LIMIT = 500;
const DESK_EMAIL = "admin@thesmpnews.com";

export function fileKey(src) {
  let path = src.split("?")[0] ?? src;
  try {
    path = decodeURIComponent(path);
  } catch {
    // keep the raw path when the address is not encoded
  }
  const name = path.split("/").pop() ?? path;
  return name.replace(/^\d+px-/i, "").replace(/_/g, " ").toLowerCase();
}

export function utf8Base64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function utf8FromBase64(text) {
  const binary = atob(text.replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** Checks a GO request. Returns the marks, or a sentence explaining why it cannot be sent. */
export function takeFlags(body) {
  if (!body || (body.when !== "next" && body.when !== "now")) return { error: "Choose next edition or replace now." };
  if (!Array.isArray(body.flags) || body.flags.length === 0) return { error: "Mark at least one picture." };
  if (body.flags.length > MAX_FLAGS) return { error: "40 pictures at a time." };
  const flags = [];
  for (const row of body.flags) {
    if (!row || typeof row.story !== "string" || typeof row.file !== "string") return { error: "A mark was incomplete." };
    if (!/^[a-z0-9]{8,20}$/.test(row.story)) return { error: "A story id was not recognised." };
    if (!row.file.startsWith("https://") || row.file.length > 800) return { error: "A picture address was not recognised." };
    flags.push({
      story: row.story,
      file: row.file,
      when: body.when,
      title: clip(row.title, 180),
      section: clip(row.section, 40),
      subject: clip(row.subject, 200),
    });
  }
  return { when: body.when, flags };
}

function clip(value, max) {
  if (typeof value !== "string") return "";
  const tidy = value.replace(/\s+/g, " ").trim();
  return tidy.length > max ? tidy.slice(0, max) : tidy;
}

/** Adds marks. The same story and file are not stored twice. Each mark is also kept in notes, which the picker never reads. */
export function mergeFlags(current, incoming) {
  const flags = Array.isArray(current?.flags) ? current.flags.filter((row) => row && typeof row.story === "string" && typeof row.file === "string") : [];
  const notes = Array.isArray(current?.notes) ? current.notes.filter((row) => row && typeof row.story === "string" && typeof row.file === "string") : [];
  const at = new Date().toISOString();
  for (const row of incoming) {
    if (!flags.some((have) => have.story === row.story && fileKey(have.file) === fileKey(row.file))) {
      flags.push({ story: row.story, file: row.file });
    }
    if (notes.some((have) => have.story === row.story && fileKey(have.file) === fileKey(row.file))) continue;
    notes.push({
      at,
      when: row.when === "now" ? "now" : "next",
      story: row.story,
      title: clip(row.title, 180),
      section: clip(row.section, 40),
      subject: clip(row.subject, 200),
      file: row.file,
    });
  }
  return { about: FLAGS_ABOUT, flags, notes: notes.length > NOTE_LIMIT ? notes.slice(notes.length - NOTE_LIMIT) : notes };
}

function decodeHtml(text) {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/**
 * Stories on the live homepage, used until an edition has published review.json.
 * Artwork is skipped. The same story is kept once.
 */
export function storiesFromHtml(html) {
  const stories = [];
  const seen = new Set();
  const re = /<img\b[^>]*class="[^"]*\bpic-img\b[^"]*"[^>]*src="([^"]+)"[^>]*alt="([^"]*)"[^>]*>[\s\S]{0,1500}?<a href="(?:https:\/\/thesmpnews\.com)?\/story\/([a-z0-9]{8,20})\/">([^<]+)<\/a>/gi;
  for (const match of html.matchAll(re)) {
    const src = decodeHtml(match[1] ?? "");
    const id = match[3] ?? "";
    if (!src.startsWith("https://") || src.includes("/assets/sections/") || seen.has(id)) continue;
    seen.add(id);
    stories.push({ id, title: decodeHtml(match[4] ?? "").trim(), section: "", src, subject: decodeHtml(match[2] ?? "") });
  }
  return stories;
}

export function allowedEmail(email) {
  return typeof email === "string" && email.toLowerCase() === DESK_EMAIL;
}
