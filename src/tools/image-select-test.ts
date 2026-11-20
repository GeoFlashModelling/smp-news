import assert from "node:assert/strict";
import { parseFeed } from "../lib/feed-parse.js";
import type { Story } from "../lib/stories.js";
import { fileKey as deskFileKey, mergeFlags, storiesFromHtml, takeFlags } from "../../scheduler/flags.js";
import { captionHasHint, imageHints, titleAgrees } from "../images/hints.js";
import { canStore, emptyLibrary, fileKey, loadLibrary, settle, subjectKey } from "../images/library.js";
import { chooseListed, deathRoute, realPhoto } from "../images/select.js";
import { drifted, type StoryWriteup } from "../ai/summarise.js";
import { reviewList } from "../site/review.js";
import type { Photo } from "../images/wikimedia.js";

const NOW = new Date("2026-11-20T12:00:00Z");

function photo(over: Partial<Photo> & Pick<Photo, "src" | "subject">): Photo {
  return {
    kind: "search",
    title: over.subject,
    width: 960,
    height: 640,
    originalWidth: 1600,
    originalHeight: 1067,
    taken: 2024,
    artist: "A photographer",
    licence: "CC BY 4.0",
    via: "Wikimedia Commons",
    page: "https://example/page",
    ...over,
  };
}

function bare(title: string): Story {
  const item = { title, summary: "" } as Story["items"][number];
  return { headline: { title }, items: [item, item] } as Story;
}

const earth = photo({
  src: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/The_Earth_seen_from_Apollo_17.jpg/500px-The_Earth_seen_from_Apollo_17.jpg",
  subject: "the Earth, seen from Apollo 17",
  title: "The Earth seen from Apollo 17",
  originalWidth: 3000,
  originalHeight: 3000,
});

const bridge = photo({
  src: "https://upload.wikimedia.org/wikipedia/commons/thumb/b/b2/Kerch_Bridge.jpg/500px-Kerch_Bridge.jpg",
  subject: "Kerch Bridge",
  title: "Kerch. Crimean Bridge 2350",
});

let failed = 0;

async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`ok  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL ${name}`);
    console.error(err);
  }
}

await check("bridge hints come before the country, and the Earth is not a hint", () => {
  const hints = imageHints({
    titles: [
      "Ukraine strikes Kerch Bridge connecting Russia and Crimea",
      "Before-and-after satellite images show the damage Ukraine did to Russia's Crimean Bridge",
    ],
  });
  assert.deepEqual(hints.slice(0, 2), ["Kerch Bridge", "Crimean Bridge"]);
  assert.equal(hints.some((hint) => /earth|nasa|apollo|koala|gavel/i.test(hint)), false);
});

await check("a caption is read before the titles", () => {
  const hints = imageHints({
    caption: "Smoke over the Crimean Bridge",
    titles: ["Ukraine strikes Kerch Bridge connecting Russia and Crimea"],
  });
  assert.equal(hints[0], "Crimean Bridge");
  assert.equal(hints[1], "Kerch Bridge");
});

await check("the Earth caption does not match a bridge hint", () => {
  assert.equal(captionHasHint(earth, "Kerch Bridge"), false);
  assert.equal(captionHasHint(bridge, "Kerch Bridge"), true);
});

await check("one shared word is not enough to keep a photo", () => {
  const story = "Apple is reportedly developing an autonomous AI agent for Mac computers";
  const fruit = photo({ src: "https://example/apple.jpg", subject: "Apple Malus domestica Zoete Peppel", title: "Apple Malus domestica Zoete Peppel" });
  const lloyd = photo({ src: "https://example/lloyd.jpg", subject: "Carli Lloyd pointing", title: "Carli Lloyd pointing" });
  const towers = photo({ src: "https://example/towers.jpg", subject: "Castle Towers Mountain", title: "Castle Towers Mountain" });
  const face = photo({ src: "https://example/albanese.jpg", subject: "Anthony Albanese portrait", title: "Anthony Albanese portrait" });
  assert.equal(titleAgrees(fruit, "Apple", story), false);
  assert.equal(titleAgrees(lloyd, "Lloyd", "Lloyd Rayney takes legal action against Meta"), false);
  assert.equal(titleAgrees(towers, "Castle Towers", "Castle Towers Shopping Centre: Two stabbed as emergency services swarm scene"), false);
  assert.equal(titleAgrees(face, "Anthony Albanese", "Anthony Albanese meets with Xi Jinping at APEC"), true);
  assert.equal(titleAgrees(bridge, "Kerch Bridge", "Ukraine strikes Kerch Bridge connecting Russia and Crimea"), true);
});

await check("a logo, banner or warning graphic is not a photo", () => {
  const banner = photo({ src: "https://upload.wikimedia.org/x/500px-Facebook-IU.png", subject: "Facebook-IU", width: 500, height: 120 });
  const sign = photo({ src: "https://upload.wikimedia.org/x/500px-Warning.fv.png", subject: "Warning.fv", width: 500, height: 500 });
  const strip = photo({ src: "https://upload.wikimedia.org/x/500px-Strip.jpg", subject: "Strip", width: 500, height: 120 });
  assert.equal(realPhoto(banner), false);
  assert.equal(realPhoto(sign), false);
  assert.equal(realPhoto(strip), false);
  assert.equal(realPhoto(bridge), true);
});

await check("a summary is not shown once its reports have left the story", () => {
  const prev = {
    summary: { headline: "Cricketers speak out regarding the sandpaper incident", summary: [], agreed: [], differences: [], only_reported_by: [], conflicts: [] },
    sources: { S1: { name: "ABC News", url: "https://abc.example/sandpaper" } },
    owners: ["abc"],
    model: "m",
    paid: false,
    written: NOW.toISOString(),
  } as StoryWriteup;
  const inquest = { items: [{ url: "https://abc.example/inquest" }, { url: "https://7news.example/inquest" }, { url: "https://watoday.example/inquest" }] } as unknown as Story;
  const same = { items: [{ url: "https://abc.example/sandpaper" }, { url: "https://other.example/sandpaper" }] } as unknown as Story;
  assert.equal(drifted(prev, inquest), true);
  assert.equal(drifted(prev, same), false);
});

await check("a world story whose hint is a bridge does not take the Earth file", async () => {
  const queries: string[] = [];
  const chosen = await chooseListed(
    ["Kerch Bridge", "Crimean Bridge"],
    emptyLibrary(),
    async (hint) => {
      queries.push(hint);
      return hint === "Kerch Bridge" ? [earth, bridge] : [earth];
    },
    (item, hint) => captionHasHint(item, hint),
    new Set(),
  );
  assert.equal(chosen?.photo.src, bridge.src);
  assert.equal(queries.some((query) => /earth|nasa|apollo/i.test(query)), false);
});

await check("a proven file is kept and nothing is searched", async () => {
  const lib = emptyLibrary();
  const kept = photo({ src: "https://example/kept.jpg", subject: "Kerch Bridge", title: "Kerch Bridge" });
  lib.proven[subjectKey("Kerch Bridge")] = kept;
  let calls = 0;
  const chosen = await chooseListed(["Kerch Bridge"], lib, async () => {
    calls++;
    return [earth];
  }, (item, hint) => captionHasHint(item, hint), new Set());
  assert.equal(calls, 0);
  assert.equal(chosen?.photo.src, kept.src);
});

await check("a rejected file is never chosen", async () => {
  const lib = emptyLibrary();
  const bad = photo({ src: "https://example/bad.jpg", subject: "Kerch Bridge", title: "Kerch Bridge" });
  const next = photo({ src: "https://example/next.jpg", subject: "Kerch Bridge", title: "Kerch Bridge from the east" });
  lib.proven[subjectKey("Kerch Bridge")] = bad;
  lib.rejected[subjectKey("Kerch Bridge")] = [fileKey(bad.src)];
  const chosen = await chooseListed(["Kerch Bridge"], lib, async () => [bad, next], (item, hint) => captionHasHint(item, hint), new Set());
  assert.equal(chosen?.photo.src, next.src);
});

await check("the second story gets the next match", async () => {
  const lib = emptyLibrary();
  const first = photo({ src: "https://example/first.jpg", subject: "Kerch Bridge", title: "Kerch Bridge" });
  const second = photo({ src: "https://example/second.jpg", subject: "Kerch Bridge", title: "Kerch Bridge at dusk" });
  lib.proven[subjectKey("Kerch Bridge")] = first;
  const chosen = await chooseListed(
    ["Kerch Bridge"],
    lib,
    async () => [first, second],
    (item, hint) => captionHasHint(item, hint),
    new Set([fileKey(first.src)]),
  );
  assert.equal(chosen?.photo.src, second.src);
});

await check("a 400 px file is shown at most once and is not stored", async () => {
  const small = photo({
    src: "https://example/small.jpg",
    subject: "Kerch Bridge",
    title: "Kerch Bridge",
    width: 400,
    height: 300,
    originalWidth: 400,
    originalHeight: 300,
    taken: 2024,
  });
  assert.equal(canStore(small, false, NOW), false);
  const lib = emptyLibrary();
  lib.holding.s = { subject: "Kerch Bridge", photo: small, at: NOW.toISOString() };
  settle(lib, [], new Set(["s"]), NOW, () => false);
  assert.equal(lib.proven[subjectKey("Kerch Bridge")], undefined);
  assert.equal(lib.once[subjectKey("Kerch Bridge")]?.includes(fileKey(small.src)), true);
  const again = await chooseListed(["Kerch Bridge"], lib, async () => [small], (item, hint) => captionHasHint(item, hint), new Set());
  assert.equal(again, null);
});

await check("a 2006 place file is not stored", () => {
  const old = photo({ src: "https://example/old.jpg", subject: "Kerch Bridge", title: "Kerch Bridge", originalWidth: 2400, originalHeight: 1600, taken: 2006 });
  assert.equal(canStore(old, false, NOW), false);
});

await check("a person from 15 years ago is not stored, nor a person with no date", () => {
  const oldFace = photo({ src: "https://example/face.jpg", subject: "Vladimir Putin", title: "Vladimir Putin", originalWidth: 2000, originalHeight: 2500, taken: 2011, person: true });
  const undated = photo({ src: "https://example/undated.jpg", subject: "Vladimir Putin", title: "Vladimir Putin", originalWidth: 2000, originalHeight: 2500, person: true, taken: undefined });
  const recent = photo({ src: "https://example/recent.jpg", subject: "Vladimir Putin", title: "Vladimir Putin", originalWidth: 2000, originalHeight: 2000, taken: 2022, person: true });
  assert.equal(canStore(oldFace, true, NOW), false);
  assert.equal(canStore(undated, true, NOW), false);
  assert.equal(canStore(recent, true, NOW), true);
});

await check("a large place with no date may be stored", () => {
  const place = photo({ src: "https://example/place.jpg", subject: "Kerch Bridge", originalWidth: 1800, originalHeight: 1200, taken: undefined });
  assert.equal(canStore(place, false, NOW), true);
});

await check("an unflagged photo still on the story becomes proven", () => {
  const lib = emptyLibrary();
  const pic = photo({ src: "https://example/pic.jpg", subject: "Kerch Bridge", title: "Kerch Bridge", originalWidth: 2000, taken: 2023 });
  lib.holding.story1 = { subject: "Kerch Bridge", photo: pic, at: NOW.toISOString() };
  settle(lib, [], new Set(["story1"]), NOW, () => false);
  assert.equal(lib.proven[subjectKey("Kerch Bridge")]?.src, pic.src);
  assert.equal(lib.holding.story1?.photo.src, pic.src);
});

await check("a flag drops the photo and the file is not used for that subject again", async () => {
  const lib = emptyLibrary();
  const pic = photo({ src: "https://example/flagged.jpg", subject: "Kerch Bridge", title: "Kerch Bridge", originalWidth: 2000, taken: 2023 });
  lib.holding.story1 = { subject: "Kerch Bridge", photo: pic, at: NOW.toISOString() };
  const flag = [{ story: "story1", file: pic.src }];
  settle(lib, flag, new Set(["story1"]), NOW, () => false);
  assert.equal(lib.holding.story1, undefined);
  assert.equal(lib.proven[subjectKey("Kerch Bridge")], undefined);
  settle(lib, flag, new Set(["story1"]), NOW, () => false);
  assert.equal(lib.rejected["*"], undefined);
  const chosen = await chooseListed(["Kerch Bridge"], lib, async () => [pic], (item, hint) => captionHasHint(item, hint), new Set());
  assert.equal(chosen, null);
});

await check("old chosen: memories are ignored", () => {
  const lib = loadLibrary({
    version: 7,
    entries: { "chosen:3nlnmpqadd": { value: { src: earth.src, subject: "the Earth" }, checked: "2026-11-20T00:00:00Z" } },
  });
  assert.equal(Object.keys(lib.proven).length, 0);
  assert.equal(Object.keys(lib.holding).length, 0);
  const mixed = loadLibrary({ version: 1, proven: {}, entries: { "chosen:abc": { src: earth.src } } });
  assert.equal(Object.keys(mixed.proven).length, 0);
});

await check("a shooting follows the hint search, and a quiet death does not", () => {
  assert.equal(deathRoute(bare("Man shot dead in Kerch")), "hints");
  assert.equal(deathRoute(bare("Novelist dies at 88")), "quiet");
  assert.equal(deathRoute(bare("Ukraine strikes Kerch Bridge connecting Russia and Crimea")), "hints");
});

await check("a feed caption is kept and a media description is not treated as one", () => {
  const xml = `<?xml version="1.0"?><rss><channel>
<item>
<title>Ukraine strikes Kerch Bridge</title>
<link>https://example.com/a</link>
<description>The lede names the bridge too</description>
<media:content url="https://cdn.example/secret.jpg">
<caption>The Crimean Bridge after the strike</caption>
<media:description>ABC lede that must not be the caption</media:description>
</media:content>
</item>
<item>
<title>No caption here</title>
<link>https://example.com/b</link>
<media:description>This is a lede, not a caption</media:description>
</item>
</channel></rss>`;
  const items = parseFeed(xml);
  assert.equal(items[0]?.caption, "The Crimean Bridge after the strike");
  assert.equal(items[0]?.summary.includes("ABC lede"), false);
  assert.equal(items[1]?.caption, "");
  assert.equal(items[0]?.summary.includes("secret.jpg"), false);
});

await check("the desk and the edition treat a thumbnail and the full file as the same picture", () => {
  const thumb = "https://upload.wikimedia.org/wikipedia/commons/thumb/b/b2/Kerch_Bridge.jpg/500px-Kerch_Bridge.jpg";
  const full = "https://upload.wikimedia.org/wikipedia/commons/b/b2/Kerch_Bridge.jpg";
  assert.equal(deskFileKey(thumb), fileKey(full));
});

await check("GO accepts a batch and refuses an empty one", () => {
  const taken = takeFlags({ when: "next", flags: [{ story: "3nlnmpqadd", file: "https://example/kerch.jpg" }] });
  assert.equal("error" in taken, false);
  const empty = takeFlags({ when: "now", flags: [] });
  assert.equal("error" in empty ? empty.error : "", "Mark at least one picture.");
});

await check("several marks are saved once each", () => {
  const first = mergeFlags({ flags: [] }, [{ story: "3nlnmpqadd", file: "https://example/500px-Kerch_Bridge.jpg" }]);
  const second = mergeFlags(first, [
    { story: "3nlnmpqadd", file: "https://example/Kerch_Bridge.jpg" },
    { story: "abcdef1234", file: "https://example/other.jpg" },
  ]);
  assert.equal(second.flags.length, 2);
  assert.equal(second.flags[1]?.story, "abcdef1234");
  assert.equal(second.notes.length, 2);
  assert.equal(second.notes[0]?.story, "3nlnmpqadd");
  assert.equal(second.notes[1]?.file, "https://example/other.jpg");
});

await check("a flag note keeps the headline and what the picture shows", () => {
  const taken = takeFlags({
    when: "now",
    flags: [{ story: "3nlnmpqadd", file: "https://example/apple.jpg", title: "Apple is developing an AI agent", section: "AI, Tech & Gadgets", subject: "Apple Malus domestica" }],
  });
  if ("error" in taken) throw new Error(taken.error);
  const saved = mergeFlags({ flags: [], notes: [] }, taken.flags);
  assert.equal(saved.notes[0]?.when, "now");
  assert.equal(saved.notes[0]?.title, "Apple is developing an AI agent");
  assert.equal(saved.notes[0]?.subject, "Apple Malus domestica");
  const again = mergeFlags(saved, taken.flags);
  assert.equal(again.notes.length, 1);
});

await check("the homepage fallback reads the story card, not the section drawing", () => {
  const html = `<img title="Photo: A" class="pic-bg" src="https://example/blur.jpg" alt=""><img title="Photo: A" class="pic-img portrait" src="https://example/kerch.jpg" alt="Kerch Bridge"><h3><a href="/story/3nlnmpqadd/">Ukraine strikes Kerch Bridge</a></h3><img class="pic-img" src="/assets/sections/world.svg" alt=""><a href="/story/abcdefghij/">A drawing</a>`;
  const stories = storiesFromHtml(html);
  assert.equal(stories.length, 1);
  assert.equal(stories[0]?.id, "3nlnmpqadd");
  assert.equal(stories[0]?.title, "Ukraine strikes Kerch Bridge");
});

await check("the review list is front page first and skips a story with no photo", () => {
  const withPhoto = (id: string, title: string) => ({ id, section: "world", headline: { title }, items: [], photo: photo({ src: `https://example/${id}.jpg`, subject: title }) }) as unknown as Story;
  const bareStory = { id: "nophoto12", section: "world", headline: { title: "No picture" }, items: [] } as unknown as Story;
  const front = withPhoto("frontstory", "Front");
  const later = withPhoto("laterstory", "Later");
  const list = reviewList([front], [later, front, bareStory], NOW);
  assert.deepEqual(list.stories.map((story) => story.id), ["frontstory", "laterstory"]);
  assert.equal(list.stories[0]?.title, "Front");
});

if (failed) {
  console.error(`${failed} failed`);
  process.exitCode = 1;
} else {
  console.log("all image checks passed");
}
