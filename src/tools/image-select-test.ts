import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergePictureWork } from "../images/merge.js";
import { feedBodies, parseFeed } from "../lib/feed-parse.js";
import { fetchArticle, rememberFeedArticles } from "../lib/article.js";
import type { Story } from "../lib/stories.js";
import { fileKey as deskFileKey, mergeFlags, storiesFromHtml, takeFlags } from "../../scheduler/flags.js";
import { blocked, canStore, emptyLibrary, fileKey, freeStandIns, heldBlocked, loadLibrary, settle, subjectKey, type PhotoLibrary } from "../images/library.js";
import { storyForModel } from "../images/ollama.js";
import { deathRoute, gatherCandidates, heldGrew, medicalOrder, namedEnough, policeOutgrown, realPhoto, safeSearches, stillAbout } from "../images/select.js";
import { isParty, namesIn, storyEntities } from "../images/wikidata.js";
import { ImageCache } from "../images/cache.js";
import { isCrimeStory, isPoliceStandIn, policeOf } from "../images/standin.js";
import { abroadAll, abroadOf, ladderPools, locatedIn, shotAtEvent, stillInPool, takeTurns, topicsOf, unfitTitle } from "../images/ladder.js";
import type { Entity } from "../images/wikidata.js";
import { fileByTitle } from "../lib/stories.js";
import { hostedName } from "../site/host-photos.js";
import { isDeathStory, medicalPhoto, medicalRows } from "../images/death.js";
import { keepApart, saysMixed, splitApart } from "../lib/apart.js";
import { clusterItems, regionsIn, townStatesIn } from "../lib/cluster.js";
import { stripBoilerplate, type Item } from "../lib/normalise.js";
import { drifted, type StoryWriteup } from "../ai/summarise.js";
import { ownerCount, selectSources, type SourceBlock } from "../ai/prompt.js";
import { validateSummary } from "../ai/validate.js";
import { reviewList } from "../site/review.js";
import { notAPhotoFile, safeDecode, type Photo } from "../images/wikimedia.js";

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

function reports(titles: string[], summaries: string[] = []): Story {
  const items = titles.map((title, i) => ({ title, summary: summaries[i] ?? "", url: `https://example/${i}` }) as Story["items"][number]);
  return { headline: items[0], items } as Story;
}

/** The first photo the candidate step would offer whose own name contains the search. */
async function chooseListed(hints: string[], lib: PhotoLibrary, findMore: (hint: string) => Promise<Photo[]>, used: Set<string>) {
  const named = (item: Photo, hint: string) => hint.toLowerCase().split(/\s+/).every((w) => `${item.title ?? ""} ${item.subject}`.toLowerCase().includes(w));
  const offered = await gatherCandidates(hints, lib, findMore, () => true, used);
  return offered.find((o) => named(o.photo, o.hint)) ?? null;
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

await check("the model's searches are refused when they name something the story does not, or a person in a death", () => {
  const text = "Mother of teen fatally shot by WA police breaks silence at inquest into the death of James Hollands in Perth";
  const searches = ["James Hollands memorial", "Perth police station", "Debenhams department store", "police car"];
  assert.deepEqual(safeSearches(searches, text, true), ["Perth police station", "police car"]);
  assert.deepEqual(safeSearches(searches, text, false), ["James Hollands memorial", "Perth police station", "police car"]);
  assert.deepEqual(safeSearches(["Cape Town cricket stadium", "cricket ball", "ball tampering scandal", "cricket pitch"], "Sandpapergate: players speak about the Cape Town Test", false), ["Cape Town cricket stadium", "cricket ball", "ball tampering scandal"]);
});

await check("a held photo stays at publish whenever its search was allowed, and goes when the story drifts", () => {
  assert.ok(stillAbout("oil tanker", "Brent heads for its first weekly gain in five weeks as oil prices rise"));
  assert.ok(stillAbout("KFC", "Teen abandons bid to register 'YFC' trademark after KFC opposition"));
  assert.ok(stillAbout("AI jobs", "The AI revolution: will I lose my job?"));
  assert.ok(!stillAbout("Debenhams department store", "David Jones department store sales fall"));
  assert.ok(!stillAbout("cassowary road signs", "Queensland floods close the Bruce Highway"));
  assert.ok(!stillAbout("Bank of England", "Bank holiday trading hours"));
});

await check("a crime story's stand-in is its own state's police, and none when the state is unclear", () => {
  const story = (titles: string[], section: string) => ({ ...reports(titles), section }) as Story;
  assert.equal(policeOf(story(["Five teenagers face court after fatal shooting in Loganholme"], "local-qld")), "QLD");
  assert.equal(policeOf(story(["Stolen bank card leads police to Auckland burglary loot"], "new-zealand")), "NZ");
  assert.equal(policeOf(story(["Teenager charged after Sydney shopping centre stabbings"], "australia")), "NSW");
  assert.equal(policeOf(story(["Police in Perth and Sydney join drug investigation"], "australia")), null);
  assert.equal(policeOf(story(["Man sentenced over New York plot"], "world")), null);
  assert.equal(policeOf(story(["Stolen bank card transactions lead police to Auckland burglary loot"], "local-wa")), "NZ");
  assert.equal(policeOf(story(["UK teachers: have you experienced abuse in schools?"], "local-nsw")), null);
  assert.equal(policeOf(story(["Man charged after Kununurra break-in"], "local-wa")), "WA");
  // A town that is also a person's name is a place right after "in", "at", "near" or "from".
  assert.equal(policeOf(story(["Man charged with murdering woman in Logan"], "australia")), "QLD");
  assert.equal(policeOf(story(["Woman allegedly stabbed to death at Logan home"], "australia")), "QLD");
  assert.deepEqual([...regionsIn("Logan Paul charged over boxing brawl")], []);
  assert.deepEqual([...regionsIn("Logan says the team will bounce back")], []);
  assert.deepEqual([...regionsIn("Two men stabbed in Denmark")], []);
  assert.deepEqual([...townStatesIn("View from The Hill: jobless numbers")], []);
  assert.deepEqual([...townStatesIn("Robbery in Dianella leaves man unconscious")], ["WA"]);
  assert.ok(isCrimeStory(story(["Man hospitalised following stabbing in Melbourne CBD"], "local-vic"), false));
  assert.ok(!isCrimeStory(story(["Melbourne Storm boss admits coach's future holding up deals"], "sport"), false));
});

await check("a story with no photo of its own takes its topic, then its place; a crime story only a court or place", () => {
  const story = (titles: string[], section: string) => ({ ...reports(titles), section }) as Story;
  const first = (titles: string[], section: string) => topicsOf(story(titles, section))[0]?.subject;
  assert.equal(first(["Anthropic completes record-breaking initial public offering"], "world"), "Artificial intelligence");
  assert.equal(first(["Sydney Swans and North Melbourne prepare for AFLW preliminary final"], "sport"), "Australian rules football");
  assert.equal(first(["Infrastructure That Underpins Tasmanian Ag"], "local-tas"), "Farming");
  const pools = ladderPools(story(["Teenager charged after Sydney shopping centre stabbings"], "local-nsw"), [], true);
  assert.deepEqual(pools.map((p) => p.subject), ["Courts, New South Wales", "New South Wales", "Justice"]);
  // No state, place or court: still a photo, of no place.
  const nowhere = ladderPools(story(["Man charged over woman's death"], "australia"), [], true);
  assert.equal(nowhere.at(-1)?.subject, "Justice");
  const vote = ladderPools(story(["Victorian election campaign enters final week before polling day"], "local-vic"), [], false);
  assert.deepEqual(vote.slice(0, 2).map((p) => p.subject), ["Elections", "Parliament House, Melbourne"]);
  const house = ladderPools(story(["Victorian election campaign enters final week before polling day"], "politics"), [], false);
  assert.equal(house[0]?.subject, "Parliament House, Melbourne");
  // A Mining or Gaming story tries its own section's photos first, and has them even when no word names them.
  assert.equal(ladderPools(story(["PLS set to reclaim ASX's most shorted crown from Genesis Minerals after $5.7b deal quirk"], "mining"), [], false)[0]?.subject, "Mining");
  assert.equal(ladderPools(story(["Codelco commercial chief said to join Trafigura"], "mining"), [], false)[0]?.subject, "Mining");
  assert.equal(ladderPools(story(["Brent Heads for 1st Weekly Gain in 5 Weeks"], "mining"), [], false)[0]?.subject, "Oil and gas");
  assert.equal(ladderPools(story(["Stranger Than Heaven Controls Are \"Common Sense,\" Dev Says"], "gaming"), [], false)[0]?.subject, "Video games");
  assert.ok(!topicsOf(story(["Vale Graham Kennedy, the king of Australian television"], "australia")).some((t) => t.subject === "Mining"));
  assert.ok(!topicsOf(story(["Iran says it will keep enriching uranium"], "world")).some((t) => t.subject === "Mining"));
  // Rules found on the live front page, 21 Nov 2026.
  assert.equal(first(["SA Health worker found to have snooped on records of 503 patients"], "australia"), "Health");
  assert.equal(first(["Australia defeats England in record T20I run chase"], "sport"), "Cricket");
  assert.equal(first(["Media locked out of Steve Smith training session at SCG"], "sport"), "Cricket");
  assert.notEqual(first(["Steve Smith trains in covert session amid renewed saga"], "sport"), "Rail");
  assert.equal(first(["Australia-wide rallies warn freebirths will soar under new rules"], "local-qld"), "Health");
  assert.equal(first(["Top End shaken as major quake hits East Timor"], "local-nt"), "Earthquake");
  assert.equal(first(["Astronomers observe a star being consumed by a larger companion"], "science-tech"), "Astronomy");
  assert.equal(first(["Young Iranian women risk their lives to join underground ballet network"], "world"), "Performing arts");
  assert.notEqual(first(["Presumed Innocent, the Test series and the new season of footy"], "sport"), "Television");
  const trial = story(["First Human Trial to Slash Bad Cholesterol by 50% With One Injection of CRISPR Gene-Editing Therapy"], "feel-good");
  assert.ok(!isCrimeStory(trial, true));
  // The headline names the disease, the description says "clinical trial": a treatment trial, not a court.
  const mnd = story(["Farmer hopes MND trial could give her more time with family"], "local-qld");
  mnd.items[0]!.summary = "A Queensland farmer recently diagnosed with MND hopes to take part in a clinical trial aimed at halting the disease.";
  assert.ok(!isCrimeStory(mnd, true));
  assert.ok(!ladderPools(mnd, [], false).some((p) => p.subject.startsWith("Courts")));
  assert.ok(isCrimeStory(story(["Accused killer's trial begins in Brisbane"], "local-qld"), true));
  assert.ok(isCrimeStory(story(["Nurse goes on trial over patient deaths"], "local-nsw"), true));
  assert.ok(!ladderPools(trial, [], false).some((p) => p.subject.startsWith("Courts")));
  assert.ok(!isCrimeStory(story(["Jason Scott and the High Heat Are the Cool, If Raunchy, Band Americana Music Needs"], "entertainment"), true));
  assert.ok(isCrimeStory(story(["NSW gynaecologist sentenced to 16 years"], "local-nsw"), true));
  // Abroad, no court: an Australian or US courthouse would put the story somewhere else.
  const cartel = ladderPools(story(["Mexico's military captures drug kingpin, triggering violence"], "world"), [], true);
  assert.ok(!cartel.some((p) => p.subject.startsWith("Courts")));
  const premier = ladderPools(story(["Embattled premier upbeat before 'winnable' election"], "politics"), [], false);
  assert.ok(!premier.some((p) => p.subject.startsWith("Parliament House")));
  assert.equal(premier[0]?.subject, "Elections");
  const hack = ladderPools(story(["FBI's criminal information database hacked: report"], "world"), [], true);
  assert.equal(hack[0]?.subject, "Technology");
});

await check("a stabbing abroad does not join a Melbourne stabbing on the shared word", () => {
  const source = { id: "x", ai_input_allowed: true } as Item["source"];
  const at = (hour: number) => new Date(Date.UTC(2026, 10, 21, hour));
  const item = (key: string, title: string, summary: string, hour: number) => ({ key, title, summary, source: { ...source, id: key }, published: at(hour) }) as unknown as Item;
  const items = [
    item("a", "Melbourne CBD stabbing leaves 21-year-old dead as police hunt fourth suspect", "Police have arrested three males and are hunting a fourth after a 21-year-old was fatally stabbed.", 1),
    item("b", "Man in hospital after stabbing in Melbourne's CBD", "Police are searching for a man in his 30s after an alleged stabbing outside a store.", 2),
    item("c", "Man charged over stabbing of councillor who remains seriously injured in hospital", "A man has been charged with attempted murder after an Independent councillor was seriously injured in a stabbing. Ibrar Ali was attacked on Thursday, West Yorkshire Police confirmed.", 3),
  ];
  const groups = clusterItems(items).map((c) => c.items.map((i) => i.key).sort().join(""));
  assert.ok(!groups.some((g) => g.includes("c") && g.length > 1), groups.join(" | "));
});

await check("reports sharing only one word are two stories", () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 10, 20, hour));
  const item = (key: string, title: string, hour: number) => ({ key, title, summary: "", source: { id: key, ai_input_allowed: true }, published: at(hour) }) as unknown as Item;
  const items = [
    item("a", "Your five-minute guide to the must do and see things at the 2026 WA Day Festival", 1),
    item("b", "Black Friday Gift Guide", 2),
    item("c", "ESR Black Friday gift guide: Premium accessories for iPhone and iPad", 3),
  ];
  const groups = clusterItems(items).map((c) => c.items.map((i) => i.key).sort().join(""));
  assert.ok(groups.includes("bc") && groups.includes("a"), groups.join(" | "));
});

await check("two shared words that name nothing are two stories; two names are one", () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 10, 21, hour));
  const item = (key: string, title: string, hour: number) => ({ key, title, summary: "", source: { id: key, ai_input_allowed: false }, published: at(hour) }) as unknown as Item;
  const others = ["Reserve Bank holds rates steady", "Bushfire threatens homes near Margaret River", "New iPhone goes on sale in Sydney", "Swans sign midfielder from Geelong"];
  const groups = (titles: string[]) =>
    clusterItems([...titles, ...others].map((t, n) => item("abcdef"[n]!, t, n + 1)))
      .map((c) => c.items.map((i) => i.key).sort().join(""))
      .filter((g) => /[ab]/.test(g));
  assert.deepEqual(groups(["The push for tougher vape restrictions", "The case for tougher scooter restrictions"]).sort(), ["a", "b"]);
  assert.deepEqual(groups(["‘Fragile’ Chelsea must toughen up after Leeds humiliation, admits Xabi Alonso", "How to watch Chelsea vs Leeds: Live streams, TV channels & kick-off time"]), ["ab"]);
  assert.deepEqual(groups(["How much Taylor Swift owes", "Rosalía praises Taylor Swift"]).sort(), ["a", "b"]);
});

await check("an outlet's boilerplate is cut from its descriptions, and only where most of them carry it", () => {
  const item = (id: string, summary: string) => ({ source: { id }, summary }) as unknown as Item;
  const tail = " ScienceAlert stories are written, fact-checked, and edited by humans. Don't miss a story.";
  const items = [item("sa", `Cockroaches at night.${tail}`), item("sa", `Cancer vanished.${tail}`), item("sa", `Screen time and brains.${tail}`), item("sa", "No tail here at all, just a story."), item("x", `Other outlet.${tail}`)];
  stripBoilerplate(items);
  assert.deepEqual(items.map((i) => i.summary), ["Cockroaches at night.", "Cancer vanished.", "Screen time and brains.", "No tail here at all, just a story.", `Other outlet.${tail}`]);
  const two = [item("y", `A.${tail}`), item("y", `B.${tail}`)];
  stripBoilerplate(two);
  assert.equal(two[0]!.summary, `A.${tail}`);
});

await check("a fatal stabbing and a stabbing with a man in hospital, in one city, are two stories", () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 10, 21, hour));
  const item = (key: string, title: string, hour: number) => ({ key, title, summary: "", source: { id: key, ai_input_allowed: true }, published: at(hour) }) as unknown as Item;
  const items = [
    item("a", "Man in hospital after stabbing in Melbourne CBD", 1),
    item("b", "Man fighting for life after stabbing in Melbourne CBD", 2),
    item("c", "Man dead after stabbing in Melbourne CBD", 3),
    item("d", "Man dead after stabbing in Melbourne CBD, teens arrested", 4),
  ];
  const groups = clusterItems(items).map((c) => c.items.map((i) => i.key).sort().join(""));
  assert.ok(groups.includes("cd"), groups.join(" | "));
  assert.ok(!groups.some((g) => /[ab]/.test(g) && /[cd]/.test(g)), groups.join(" | "));
});

await check("a WA outlet's report of a strike abroad is World; a passing mention of Australians does not make it Australia", () => {
  const item = (source: string, sections: string[], title: string, summary: string, path: string) =>
    ({ title, summary, url: `https://example.com${path}`, sections, source: { id: source, ai_input_allowed: true } }) as unknown as Item;
  const gaza = "Israeli strike kills three distributing aid in Gaza";
  const story = {
    items: [
      item("perthnow", ["local-wa", "australia", "sport", "entertainment"], gaza, "Israel says it was targeting operatives in Gaza City.", "/news/conflict/a"),
      item("the-west", ["local-wa", "australia"], gaza, "Israel says it was targeting operatives in Gaza City.", "/news/conflict/b"),
      item("independent-uk", ["world"], `${gaza}, witnesses say`, "Seven aid workers were killed in a 2024 strike, including citizens of Australia, Britain and Poland", "/news/world/c"),
    ],
  } as unknown as Story;
  story.headline = story.items[0]!;
  fileByTitle(story);
  assert.equal(story.section, "world");
  const home = { items: [item("the-west", ["local-wa", "australia"], "Australians caught up in Gaza aid strike", "", "/news/conflict/d")] } as unknown as Story;
  home.headline = home.items[0]!;
  fileByTitle(home);
  assert.equal(home.section, "australia");
});

await check("Francesca Albanese is not the PM, and Costa Rica, Nigeria and Niger are abroad", () => {
  const item = (source: string, sections: string[], title: string, summary: string, path: string) =>
    ({ title, summary, url: `https://example.com${path}`, sections, source: { id: source, ai_input_allowed: true } }) as unknown as Item;
  const filed = (...items: Item[]) => {
    const story = { items, headline: items[0]! } as unknown as Story;
    fileByTitle(story);
    return story.section;
  };
  const everySection = ["australia", "world", "politics", "sport"];
  assert.equal(filed(item("abc", everySection, "UN rapporteur Francesca Albanese denied entry at Costa Rica Airport", "She spent two nights at the airport.", "/news/a")), "world");
  assert.equal(filed(item("abc", everySection, "Armed men kill 17 villagers in Nigeria's Plateau state", "", "/news/b")), "world");
  assert.equal(filed(item("abc", everySection, "Armed group kills 13 soldiers in western Niger attack", "", "/news/c")), "world");
  assert.equal(filed(item("abc", everySection, "Albanese defends gas reservation scheme", "", "/news/d")), "australia");
});

await check("a story with nothing else to show falls back on its section's photos", () => {
  const story = (titles: string[], section: string) => ({ ...reports(titles), section }) as Story;
  const pools = (s: Story) => ladderPools(s, [], false).map((p) => p.subject);
  assert.deepEqual(pools(story(["Scathing report slams toothless sanctions watchdog", "Strongly worded letters, little action: Report finds Australia's sanctions office is toothless"], "politics")), ["Parliament House, Canberra"]);
  assert.deepEqual(pools(story(["Tom Eliot's Schooldays"], "politics")), []);
  assert.deepEqual(pools(story(["Marine Le Pen feels under threat in France"], "politics")), ["Paris"]);
  assert.deepEqual(pools(story(["X finally gets parental controls after 20 years"], "tech")), ["Technology", "Artificial intelligence"]);
  assert.deepEqual(pools(story(["Avengers: Doomsday has brought with it more 'Marvel homework' than ever"], "entertainment")), ["Film"]);
  assert.ok(!pools(story(["Costa Rica denies entry to UN human rights expert Francesca Albanese"], "politics")).some((p) => p.startsWith("Parliament")));
  assert.deepEqual(ladderPools(story(["Man charged after watchdog raid"], "politics"), [], true).map((p) => p.subject), ["Justice"]);
});

await check("an owner's other reports add material; syndicated copies don't", () => {
  const src = (id: string, owner: string) => ({ id, name: id, owner_group: owner, ai_input_allowed: true, content_type: "news", lean: null });
  const item = (id: string, owner: string, summary: string) => ({ title: `${id} title`, summary, source: src(id, owner) }) as unknown as Item;
  const blocks = selectSources([
    item("perthnow", "Seven West Media", "A young father has died after an alleged bashing at a Perth playground sparked by a scooter dispute."),
    item("the-west", "Seven West Media", "Police say the man, 28, was punched outside the playground in Bassendean on Thursday evening and died in hospital."),
    item("7news", "Seven West Media", "A young father has died after an alleged bashing at a Perth playground sparked by a scooter dispute on Thursday."),
  ]);
  assert.equal(blocks.length, 2);
  assert.ok(blocks.some((b) => b.item.source.id === "the-west"));
  assert.equal(ownerCount(blocks), 1);
});

await check("the opening sentence must pass and stand alone; S-labels become outlet names; possessives support names", () => {
  const src = (id: string, owner: string, name: string) => ({ id, name, owner_group: owner, ai_input_allowed: true, content_type: "news", lean: null });
  const block = (id: string, owner: string, name: string, title: string, text: string): SourceBlock => ({ id, item: { title, summary: text, source: src(id, owner, name) } as unknown as Item, text });
  const blocks = [
    block("S1", "ABC", "ABC News", "UN rapporteur denied entry at Costa Rica airport", "Francesca Albanese spent two nights at the airport after Costa Rica refused her entry."),
    block("S2", "Alibaba", "South China Morning Post", "Costa Rica bars UN expert", "UN human rights chief Volker Turk said he was deeply concerned and urged New Zealand's and Australia's allies to speak."),
  ];
  const answer = (first: string) => ({
    headline: "Costa Rica bars UN expert Francesca Albanese",
    summary: [
      { text: first, sources: ["S1"] },
      { text: "Volker Turk said he was deeply concerned, the South China Morning Post reported.", sources: ["S2"] },
      { text: "Allies in Australia and New Zealand were urged to speak, S2 reported.", sources: ["S2"] },
    ],
    differences: [],
  });
  const ok = validateSummary(answer("Costa Rica refused entry to UN expert Francesca Albanese, who waited two nights at the airport."), blocks);
  assert.ok(ok.summary, ok.errors.join("; "));
  assert.equal(ok.summary!.summary[2]!.text, "Allies in Australia and New Zealand were urged to speak, South China Morning Post reported.");
  const back = validateSummary(answer("The decision has drawn public criticism from the UN."), blocks);
  assert.equal(back.summary, null);
  const unsupported = validateSummary(answer("Costa Rica refused entry to Francesca Albanese at Juan Santamaria airport in San Jose."), blocks);
  assert.equal(unsupported.summary, null);
});

await check("a Victorian home in London, a recall in NZ and a football report are not local news", () => {
  const item = (source: string, sections: string[], title: string, summary: string, path: string) =>
    ({ title, summary, url: `https://example.com${path}`, sections, source: { id: source, ai_input_allowed: true } }) as unknown as Item;
  const filed = (...items: Item[]) => {
    const story = { items, headline: items[0]! } as unknown as Story;
    fileByTitle(story);
    return story.section;
  };
  assert.equal(filed(item("toi", ["world"], "Dua Lipa's London home renovation set to finish in 2027", "the transformation of her Victorian home in Hampstead", "/world/uk/a")), "world");
  assert.notEqual(filed(item("abc", ["australia", "local-act"], "Recall of coloured sand in NZ raises alarm bells", "Products in Australia were recalled in New Zealand due to asbestos.", "/news/b")), "local-act");
  const everySection = ["australia", "world", "politics", "sport"];
  assert.equal(filed(item("abc", everySection, "Neurologist says former Wallaby is the first patient he has seen with dual disease diagnosis", "Nathan Charles is planning his wedding.", "/news/g")), "australia");
  assert.equal(filed(item("abc", everySection, "Japanese MPs probe UFO sightings as 'aliens' gather in one small town", "Lawmakers in Japan are investigating.", "/news/h")), "world");
  assert.equal(filed(item("afr", ["australia", "politics"], "Carroll sandbags Labor heartland as wipeout looms", "", "/politics/federal/x")), "politics");
  assert.equal(filed(item("afr", ["australia", "politics"], "Miners lift dividends as iron ore climbs", "", "/companies/mining/y")), "mining");
  assert.equal(filed(item("afr", ["australia", "politics"], "Bank lifts fixed home loan rates", "", "/companies/financial-services/z")), "australia");
  // A mining outlet's reports keep a WA mine's story in Mining; a big one carried mostly by general news stays local.
  const mine = (source: string, sections: string[], title: string) => item(source, sections, title, "", `/${source}/x`);
  assert.equal(filed(mine("mining-com-au", ["mining"], "Northern Star lifts Kalgoorlie output"), mine("small-caps", ["mining"], "Northern Star output up at Kalgoorlie Super Pit"), mine("the-west", ["local-wa", "australia"], "Kalgoorlie Super Pit output climbs")), "mining");
  assert.equal(filed(mine("perthnow", ["local-wa"], "Kalgoorlie Super Pit worker hurt"), mine("the-west", ["local-wa"], "Worker injured at Kalgoorlie mine"), mine("mining-com-au", ["mining"], "Super Pit worker injured")), "local-wa");
  assert.equal(filed(mine("vgc", ["gaming"], "Nintendo announces Switch 2 price cut"), mine("abc", ["australia", "world", "politics", "sport"], "Nintendo cuts Switch 2 price")), "gaming");
  // At exactly half, the mining or gaming outlet's report needs the topic in a headline (28 Nov 2026 edition).
  assert.notEqual(filed(mine("oilprice", ["mining"], "Trump Urges Putin to End Aggression as Europe Braces for U.S. Military Cuts"), mine("sbs", ["world"], "Trump says he told Putin to 'pull back' from military aggression against Europe")), "mining");
  assert.notEqual(filed(mine("gamesradar", ["gaming"], "Sebastian Stan says Thunderbolts \"felt like a success\" despite the box office"), mine("community-news-wa", ["entertainment"], "Thunderbolts was a success despite box office flop, says Sebastian Stan")), "gaming");
  assert.equal(filed(mine("mining-weekly", ["mining"], "Australian rare earths explorer Barkly delivers five-fold increase in inferred MRE"), mine("smh", ["australia"], "Barkly unveils five-fold NT rare earths resource jump")), "mining");
  assert.equal(filed(item("abc", ["local-act"], "Bystanders pull driver from burning car in Canberra", "Police praised the bystanders in Australia's capital.", "/news/c")), "local-act");
  assert.equal(
    filed(
      item("guardian-au", ["world"], "Raya injured but Madueke rescues point for Arsenal in seesaw Newcastle draw", "", "/football/2026/nov/21/d"),
      item("perthnow", ["local-wa"], "Newcastle hold Arsenal, Man City draw again in Prem", "Harvey Barnes has scored in Newcastle's draw with Arsenal.", "/sport/soccer/e"),
      item("techradar", ["tech"], "How to watch Newcastle vs Arsenal", "Watch Newcastle vs Arsenal in the Premier League.", "/entertainment/football/f"),
    ),
    "sport",
  );
});

await check("a story abroad ends with every country it names, the most named first", () => {
  assert.deepEqual(abroadAll(["Iran says it has attacked US military posts in Bahrain", "Iran attacks US bases in Bahrain"]), ["Iran", "United States"]);
  const bahrain = ladderPools(reports(["Iran says it has attacked US military posts in Bahrain"]), [], false).map((p) => p.subject);
  assert.equal(bahrain.at(-1), "United States", bahrain.join(", "));
  assert.ok(bahrain.includes("Tehran"), bahrain.join(", "));
  const mexico = ladderPools(reports(["Mexico captures top drug lord 'El Chapo Isidro'"]), [], true).map((p) => p.subject);
  assert.deepEqual(mexico.slice(-2), ["Mexico City", "Justice"]);
  assert.deepEqual(abroadAll(["New Mexico wildfire spreads"]).includes("Mexico"), false);
});

await check("owner's review, 28 Nov 2026: a place before a topic abroad, and no classroom or hospital for hard news", () => {
  const order = (titles: string[], crime = false) => ladderPools(reports(titles), [], crime).map((p) => p.subject);
  assert.deepEqual(abroadAll(["US military repelled drones at UK airbase this month: Report"]), ["United Kingdom", "United States"]);
  const gaza = order(["Israeli strike kills two Doctors Without Borders staff in Gaza", "Doctors Without Borders 'outraged' over Israeli strike on Gaza clinic"]);
  assert.equal(gaza[0], "Gaza Strip", gaza.join(", "));
  assert.ok(!gaza.includes("Health"), gaza.join(", "));
  const kabul = order(["Afghanistan school explosion kills 7 pupils, over 90 injured"]);
  assert.equal(kabul[0], "Kabul", kabul.join(", "));
  assert.ok(!kabul.includes("Education"), kabul.join(", "));
  const camp = order(["Police investigate allegations a school camp staffer inappropriately touched students"], true);
  assert.ok(!camp.includes("Education") && camp.at(-1) === "Justice", camp.join(", "));
  const cricket = order(["Cricket: England win the Ashes Test in London"]);
  assert.ok(cricket.indexOf("Cricket") < cricket.indexOf("London"), cricket.join(", "));
  const nurses = order(["Nurses strike for better pay at Melbourne hospitals"]);
  assert.equal(nurses[0], "Health", nurses.join(", "));
});

await check("a story abroad with no other pool shows its one country, the Gaza Strip when it names Gaza", () => {
  assert.equal(abroadOf(["Israeli strike kills three distributing aid in Gaza"]), "Gaza");
  assert.equal(abroadOf(["Netanyahu meets cabinet"]), "Israel and Palestine");
  assert.equal(abroadOf(["Iran attacks US bases in Bahrain"]), null);
  assert.equal(abroadOf(["Sydney man wins lottery"]), null);
  const gaza = ladderPools(reports(["Israeli strike kills three distributing aid in Gaza"]), [], false);
  assert.deepEqual(gaza.map((p) => p.subject), ["Gaza Strip"]);
  // Only as a last resort: a story with its own topic tries it first.
  const cricket = ladderPools(reports(["Cricket: England win the Ashes Test in London"]), [], false).map((p) => p.subject);
  assert.ok(cricket.indexOf("Cricket") >= 0 && cricket.indexOf("Cricket") < cricket.indexOf("London"), cricket.join(", "));
  assert.equal(cricket.at(-1), "London");
});

await check("a hosted photo keeps one file name per address, with its own extension", () => {
  const url = "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Perth.JPEG/500px-Perth.JPEG?utm_source=x";
  assert.equal(hostedName(url), hostedName(url));
  assert.match(hostedName(url), /^[0-9a-f]{16}\.jpg$/);
  assert.match(hostedName("https://upload.wikimedia.org/x/500px-Logo.png"), /\.png$/);
  assert.notEqual(hostedName(url), hostedName(url.replace("500px", "960px")));
});

await check("two quiet deaths on one machine each get a medical photo", () => {
  assert.ok(medicalPhoto(reports(["Veteran NSW politician Fred Nile dies at 92"])).files.length >= 2);
});

await check("two crash deaths each get an ambulance, their own region's first (22 Nov 2026)", () => {
  const nz = { ...reports(["Competitor killed, another injured in Whanganui motorsport crash"]), section: "new-zealand" } as Story;
  const wa = { ...reports(["Woman, 55, dies after car collides with road train on Albany Highway in WA"]), section: "local-wa" } as Story;
  const row = medicalPhoto(wa);
  assert.ok(row.files.length >= 4);
  assert.equal(medicalPhoto(nz).caption, row.caption);
  const [nzFirst] = medicalOrder(nz, row);
  const [waFirst] = medicalOrder(wa, row);
  assert.ok(row.region?.NZ?.includes(nzFirst!));
  assert.ok(row.region?.WA?.includes(waFirst!));
  const nsw = { ...reports(["3yo boy dies after being hit by car at holiday park in Bateau Bay, NSW"]), section: "local-nsw" } as Story;
  assert.ok(row.region?.NSW?.includes(medicalOrder(nsw, row)[0]!));
  assert.notEqual(nzFirst, waFirst);
  assert.equal(new Set(medicalOrder(wa, row)).size, row.files.length);
  assert.equal(medicalPhoto(reports(["3yo boy dies after being hit by car at holiday park in Bateau Bay, NSW"])).caption, row.caption);
  assert.equal(medicalPhoto(reports(["Veteran NSW politician Fred Nile dies at 92"])).caption, "a stethoscope");
  // Once its own row is all shown, a death falls back to the stethoscopes (a measles death had none on 22 Nov 2026).
  assert.deepEqual(medicalRows(wa).map((r) => r.caption), [row.caption, "a stethoscope"]);
  assert.ok(medicalRows(reports(["Fred Nile dies at 92"])).length === 1 && medicalRows(reports(["Fred Nile dies at 92"]))[0]!.files.length >= 11);
});

await check("a pool lists its categories in turn, so a big first category leaves room for the rest (22 Nov 2026)", () => {
  // Economy's "Money" (141 files) filled all 160 listed, so wallets and bank branches were never seen.
  assert.deepEqual(takeTurns([["m1", "m2", "m3"], ["w1"], ["c1", "c2"]]), ["m1", "w1", "c1", "m2", "c2", "m3"]);
  assert.deepEqual(takeTurns([]), []);
  // A file name with a bare "%" is not an address: it crashed a picture machine ("URI malformed").
  assert.equal(notAPhotoFile("100% Pure circuit board.jpg"), false);
  assert.equal(safeDecode("Chip_%E2%80%93_close-up.jpg"), "Chip_–_close-up.jpg");
});

await check("airlifted to hospital is an accident, not Health", () => {
  assert.ok(!topicsOf(reports(["One person dead, two airlifted to hospital after being trapped in house collapse"])).some((t) => t.subject === "Health"));
  assert.ok(topicsOf(reports(["Queensland hospital wait times blow out"])).some((t) => t.subject === "Health"));
  const subjects = (title: string) => topicsOf(reports([title])).map((t) => t.subject);
  assert.ok(subjects("Sydney set to swelter as heatwave hits NSW").includes("Heat"));
  assert.ok(!subjects("Sydney set to swelter as heatwave hits NSW").includes("Storm"));
  assert.ok(subjects("Severe thunderstorms lash Brisbane").includes("Storm"));
});

await check("topic words in another sense do not pick a pool", () => {
  const subjects = (title: string) => topicsOf(reports([title])).map((t) => t.subject);
  assert.ok(!subjects("At least 24 dead after boat taking passengers to funeral capsizes in Nigeria").includes("Air travel"));
  assert.ok(subjects("Qantas passengers stranded at Perth Airport").includes("Air travel"));
  assert.ok(!subjects("Recall of coloured sand in NZ raises 'serious alarm bells'").includes("Cars"));
  assert.ok(subjects("Toyota recalls 12,000 utes over faulty airbags").includes("Cars"));
  assert.ok(!subjects("Letterbox port poisoning: Renewed push to solve death of Dave Davan").includes("Shipping"));
  assert.ok(subjects("Strike shuts the Port of Melbourne").includes("Shipping"));
  const walkley = subjects("Nine takes home the lion’s share at 2026 Walkley Awards");
  assert.ok(!walkley.includes("Share market") && !walkley.includes("Wildlife"), walkley.join(", "));
  assert.ok(!subjects("Princess Catherine shares cancer experience").includes("Share market"));
  assert.ok(subjects("BHP shares jump on copper price").includes("Share market"));
  assert.ok(subjects("Asia shares head for worst week since 2020").includes("Share market"));
});

await check("a crime word in a few of many headlines, or a drone shot down, is not a crime story (22 Nov 2026)", () => {
  const story = (titles: string[], section: string, summaries: string[] = []) => ({ ...reports(titles, summaries), section }) as Story;
  const patriarchy = "Grand Theft Auto is actually a manual, and it might just crash the patriarchy";
  const game = story([
    patriarchy, patriarchy, patriarchy,
    "'Grand Theft Auto VI: The Album' Is All Over the Place (in a Good Way)",
    "Is the moral panic over Grand Theft Auto valid?",
    "Adelaide radio hosts among first to complete Grand Theft Auto VI",
    "'A new record for entertainment': Grand Theft Auto VI sales hit $3.8bn on first day of release",
    "Grand Theft Auto VI: The Right's Newest Culture War Is Over a Video Game",
    "'The greatest game ever made': readers and Guardian staff on Grand Theft Auto VI",
    "Grand Theft Auto VI and How We Spend Our Time",
    "Police issue Grand Theft Auto VI warnings as game finally launches this week",
    "'Grand Theft Auto 6' Is a Perfect Game. Rushing Through It Would Be a Mistake",
  ], "tech");
  assert.ok(!isCrimeStory(game, false));
  assert.ok(isCrimeStory(story(["Man charged over woman's death in Logan", "Logan woman's death: partner to face court", "Tributes flow for Logan mother"], "local-qld"), true));
  const strikes = story(
    ["Bahrain says Iran struck industrial site as tankers hit in Hormuz", "Iran says it has attacked US military posts in Bahrain"],
    "world",
    ["Bahrain accused Iran of striking a civilian industrial site on Saturday evening. Tehran reported shooting down a drone."],
  );
  assert.ok(!isCrimeStory(strikes, false));
  assert.ok(!ladderPools(strikes, [], false).some((p) => p.subject === "Justice"));
  // France 24's own words, typo and all.
  strikes.items[0]!.summary = "Tehran reported shooting dow a US drone amid stalled efforts to end the war.";
  assert.ok(!isCrimeStory(strikes, false));
  assert.ok(isCrimeStory(story(["Two hurt in shooting at Perth shopping centre"], "local-wa"), false));
  // A held police vehicle is recognised, so it goes once its story is no longer a crime story.
  assert.ok(isPoliceStandIn(photo({ src: "https://example/sapol.jpg", subject: "South Australia Police vehicle", standIn: true })));
  assert.ok(!isPoliceStandIn(photo({ src: "https://example/court.jpg", subject: "Courts, South Australia", standIn: true, related: true })));
});

await check("a fire in a building is not a bushfire; the Moon is astronomy, not a laboratory (22 Nov 2026)", () => {
  const subjects = (titles: string[]) => topicsOf(reports(titles)).map((t) => t.subject);
  assert.ok(!subjects(["Three killed in blaze at Indonesian candy factory", "Fire at confectionery factory in Indonesia leaves three dead"]).includes("Bushfire"));
  assert.ok(subjects(["Blaze threatens homes as firefighters battle bushfire near Perth"]).includes("Bushfire"));
  assert.equal(subjects(["Don't turn the moon into the Wild West, scientists warn", "Scientists turn Moon dust into LEGO-like bricks for future lunar bases"])[0], "Astronomy");
  assert.ok(!subjects(["Bruno Mars announces Australian tour"]).includes("Astronomy"));
});

await check("each animal has its own pool; police fines, side hustles and motorsport deaths find theirs (22 Nov 2026)", () => {
  const subjects = (titles: string[]) => topicsOf(reports(titles)).map((t) => t.subject);
  const whale = subjects(["Whale carcass at Preston Beach triggers warning to the public"]);
  assert.equal(whale[0], "Whales");
  assert.ok(!whale.includes("Wildlife"));
  assert.ok(!subjects(["Wallabies defeat Wales in Cardiff test"]).includes("Kangaroos"));
  assert.equal(subjects(["Troubled barramundi hatchery releases first fish in years"])[0], "Fish and fishing");
  assert.ok(!subjects(["Mark Fisher named new Socceroos assistant"]).includes("Fish and fishing"));
  assert.ok(!subjects(["Roos welcome timely test before Grand Final as Fish call looms for Swans"]).includes("Fish and fishing"));
  assert.ok(!subjects(["Forest & Bird, NZDF cyber attacks likely unrelated, expert says"]).includes("Birds"));
  assert.ok(subjects(["Third penguin death in a week deepens concern of bird flu"]).includes("Birds"));
  assert.ok(subjects(["Fishing ban extended along Gold Coast"]).includes("Fish and fishing"));
  assert.equal(subjects(["Endangered species list grows by 40 animals"])[0], "Wildlife");
  assert.ok(!subjects(["Hair dye that turns your head into a brain-computer interface, the work of a new study"]).includes("Work"));
  assert.ok(subjects(["Competitor killed, another injured in Whanganui motorsport crash"]).includes("Motor racing"));
  const racer = reports(["Competitor killed, another injured in Whanganui motorsport crash", "Whanganui hill climb crash: Competitor dies, another seriously injured"]);
  assert.ok(isDeathStory(racer));
  // A police car held from before goes: a fresh pick takes the medical photo.
  const nzPolice = photo({ src: "https://example/nz-police.jpg", subject: "New Zealand Police car", standIn: true });
  assert.ok(policeOutgrown({ ...racer, section: "new-zealand" } as Story, nzPolice, false));
  assert.ok(!policeOutgrown(reports(["Police arrest man after Perth stabbing"]), nzPolice, false));
  // An alleged attack is a crime to search for, not a quiet death; a heart attack still is one.
  const attack = reports([
    "Man, 35, dies after striking glass window during arrest in Potts Point",
    "Potts Point, NSW: Man killed after alleged break and enter attack in Sydney",
    "NSW Police are investigating after a man died following an arrest attempt in Potts Point",
  ]);
  assert.equal(deathRoute(attack), "hints");
  assert.ok(!policeOutgrown({ ...attack, section: "local-nsw" } as Story, nzPolice, false));
  assert.equal(deathRoute(reports(["Man dies of heart attack while hiking in Blue Mountains"])), "quiet");
  const story = (titles: string[], section: string) => ({ ...reports(titles), section }) as Story;
  const fines = story(["Police fining more drivers in this state for seatbelt offences"], "local-tas");
  assert.ok(!isCrimeStory(fines, true));
  assert.ok(subjects(["Police fining more drivers in this state for seatbelt offences"]).includes("Roads"));
  assert.ok(!isCrimeStory(story(["WA Police issue warning to 8000 teens heading south for Leavers"], "local-wa"), false));
  assert.ok(isCrimeStory(story(["Police arrest man after Perth stabbing"], "local-wa"), false));
  assert.ok(isCrimeStory(story(["Police hunt driver after fatal hit-and-run in Logan"], "local-qld"), false));
});

await check("Premier League is football, not politics; a navy ship is not shown on a war abroad", () => {
  const match = ladderPools(reports(["Newcastle hold Arsenal, Man City draw again in Premier League"]), [], false);
  assert.ok(!match.some((p) => p.subject.startsWith("Parliament")), match.map((p) => p.subject).join(", "));
  const bahrain = ladderPools(reports(["Iran attacks US military bases in Bahrain"]), [], false);
  assert.ok(!bahrain.some((p) => p.subject === "Defence"), bahrain.map((p) => p.subject).join(", "));
  const poland = ladderPools(reports(["Poland says Russian missiles violated airspace, defence minister says"]), [], false);
  assert.ok(!poland.some((p) => p.subject.startsWith("Parliament")), poland.map((p) => p.subject).join(", "));
  const pm = ladderPools(reports(["'He certainly heard it': PM backs up his jab at Putin"]), [], false);
  assert.ok(pm.some((p) => p.subject === "Parliament House, Canberra"), pm.map((p) => p.subject).join(", "));
  const british = ladderPools(reports(["British PM Burnham's big worry isn't Brexit, it's Trump and Iran"]), [], false);
  assert.ok(!british.some((p) => p.subject.startsWith("Parliament")), british.map((p) => p.subject).join(", "));
  const nz = ladderPools(reports(["NZ First MP defies calls to quit Parliament"]), [], false);
  assert.ok(nz.some((p) => p.subject === "New Zealand Parliament"), nz.map((p) => p.subject).join(", "));
  const home = ladderPools(reports(["ADF troops deploy to flood-hit towns in Queensland"]), [], false);
  assert.ok(home.some((p) => p.subject === "Defence"), home.map((p) => p.subject).join(", "));
});

await check("the place where it happened comes before the country named as the attacker", () => {
  assert.ok(locatedIn("Russian missile attack on Zelensky's hometown in central Ukraine kills two", "Ukraine"));
  assert.equal(locatedIn("Russian missile attack on Zelensky's hometown in central Ukraine kills two", "Russia"), false);
  const place = (name: string, mentions: number) => ({ name, mentions, kind: "place", item: { id: name, label: name, description: "country", links: 200, types: ["Q6256"], lat: 50, lon: 30 } }) as unknown as Entity;
  const story = reports(["Russia attacks Zelensky's hometown", "Russian missile attack in central Ukraine kills two", "Russia strikes again"]);
  const pools = ladderPools(story, [place("Russia", 3), place("Ukraine", 1)], false).map((p) => p.subject);
  assert.ok(pools.indexOf("Ukraine") < pools.indexOf("Russia"), pools.join(", "));
});

await check("a story the writer calls mixed is split apart from the next edition", () => {
  const claim = (text: string) => ({ text, cites: [] });
  const summary = (headline: string, first = "") => ({ headline, summary: first ? [claim(first)] : [], differences: [] });
  assert.ok(saysMixed(summary("Reports cover unrelated events in politics and sport")));
  assert.ok(saysMixed(summary("Takeaways", "The reports describe two separate events.")));
  assert.ok(!saysMixed(summary("Separatists clash with police in Spain")));
  assert.ok(saysMixed(summary("Police investigate separate stabbing incidents in Melbourne and West Yorkshire")));
  assert.ok(saysMixed(summary("Stabbings in Melbourne and Leeds")));
  assert.ok(!saysMixed(summary("Storms hit homes in Perth and Sydney")));
  assert.ok(!saysMixed(summary("Floods in Queensland and New South Wales")));
  const item = (key: string, hour: number) => ({ key, title: `Report ${key}`, published: new Date(Date.UTC(2026, 10, 21, hour)) }) as never;
  const now = new Date(Date.UTC(2026, 10, 21, 12));
  const apart = { file: "", state: { pairs: {} } };
  keepApart(apart, ["a", "b"], now);
  const cluster = { items: [item("a", 1), item("b", 2), item("c", 3)], first: new Date(0), last: new Date(0) };
  const { clusters, split } = splitApart([cluster], apart);
  assert.equal(split, 1);
  assert.deepEqual(clusters.map((c) => c.items.map((i: { key: string }) => i.key)), [["a", "c"], ["b"]]);
});

await check("a round-up of several incidents is not a mix, and one syndicated headline is never kept apart", () => {
  const summary = (headline: string) => ({ headline, summary: [], differences: [] });
  const roundUp = ["One dead, two injured in separate stabbings in Melbourne", "Police investigate three Melbourne stabbings, one fatal"];
  assert.ok(!saysMixed(summary("Police investigate separate stabbings in Melbourne"), roundUp));
  assert.ok(saysMixed(summary("Police investigate separate stabbings in Melbourne"), ["Man stabbed in Melbourne CBD", "Teen stabbed in Bradford"]));
  assert.ok(saysMixed(summary("Stabbings in Melbourne and Leeds"), roundUp));
  assert.ok(saysMixed(summary("Reports cover unrelated events"), ["Two different approaches to the budget"]));
  const item = (key: string, title: string, hour: number) => ({ key, title, published: new Date(Date.UTC(2026, 10, 21, hour)) }) as never;
  const apart = { file: "", state: { pairs: {} } };
  keepApart(apart, ["a", "b", "c"], new Date(Date.UTC(2026, 10, 21, 12)));
  const same = "One dead, two injured in separate stabbings in Melbourne";
  const cluster = { items: [item("a", same, 1), item("b", same, 1), item("c", "Teen stabbed in Bradford", 2)], first: new Date(0), last: new Date(0) };
  assert.deepEqual(splitApart([cluster], apart).clusters.map((c) => c.items.map((i: { key: string }) => i.key)), [["a", "b"], ["c"]]);
});

await check("a royal is matched by title as well as name", () => {
  const names = namesIn(["Princess Catherine reflects on cancer journey in new documentary", "Princess of Wales speaks about impact of cancer diagnosis"]);
  assert.ok(names.has("Princess Catherine"));
  assert.ok(names.has("Princess of Wales"));
  assert.ok(namesIn(["NSW gynaecologist Dr Glenn Taylor sentenced to 16 years behind bars"]).has("Glenn Taylor"));
});

await check("a political party's logo never stands for a story", () => {
  const item = (types: string[], description: string) => ({ id: "Q1", label: "x", description, links: 50, types });
  assert.ok(isParty(item(["Q7278"], "")));
  assert.ok(isParty(item([], "Australian political party")));
  assert.ok(!isParty(item(["Q4830453"], "Chinese automobile manufacturer")));
});

await check("names are whole runs of capitalised words, without titles, possessives or sentence openers", () => {
  const names = namesIn([
    "Teen charged after two boys stabbed at Castle Towers shopping centre",
    "NSW gynaecologist Dr Glenn Taylor sentenced",
    "Dockers take Kodah Edwards and Archie Van Dyk with their first picks in the national draft",
    "SA Health says hospital wait times rose",
  ]);
  for (const name of ["Castle Towers", "Glenn Taylor", "Kodah Edwards", "Archie Van Dyk", "SA Health"]) assert.ok(names.has(name), name);
  for (const name of ["Teen", "Dr Glenn Taylor", "Kodah Edwards and Archie Van Dyk", "Health"]) assert.ok(!names.has(name), name);
});

await check("a sentence full of names is not Title Case; a real Title Case headline still is", () => {
  const sentence = namesIn(["Bo Derek and John Corbett adopted Gene Hackman's dog after his death"]);
  for (const name of ["Bo Derek", "John Corbett", "Gene Hackman"]) assert.ok(sentence.has(name), name);
  assert.ok(namesIn(["Prime Minister Anthony Albanese meets with President Xi in China"]).has("Anthony Albanese"));
  // Title Case names count only when another headline uses the word mid-sentence.
  assert.equal(namesIn(["Kaitlan Collins Notes Real Time Absence Was Due To White House Press Conference"]).has("Real Time Absence"), false);
});

await check("a person named in a one-report story's headline may be shown; otherwise two reports must name them", () => {
  const person = { name: "Annie Lennox", mentions: 1 } as Parameters<typeof namedEnough>[0];
  assert.ok(namedEnough(person, reports(["In 1992, Annie Lennox blew David Bowie away while rehearsing"])));
  assert.equal(namedEnough(person, reports(["Annie Lennox rehearses", "Queen tribute concert remembered"])), false);
  assert.ok(namedEnough({ ...person, mentions: 2 }, reports(["Annie Lennox rehearses", "Annie Lennox and Bowie"])));
});

await check("a fallback photo held before report counts were kept gets its one retry", () => {
  const story = reports(["One", "Two"]);
  assert.ok(heldGrew({}, story));
  assert.ok(heldGrew({ reports: 1 }, story));
  assert.equal(heldGrew({ reports: 2 }, story), false);
});

await check("the model only reads reports from outlets that allow AI use", () => {
  const story = reports(["Allowed outlet title", "Headline-only outlet title"], ["Allowed text", ""]);
  story.items[0]!.source = { ai_input_allowed: true } as Story["items"][number]["source"];
  story.items[1]!.source = { ai_input_allowed: false } as Story["items"][number]["source"];
  const told = storyForModel(story) ?? "";
  assert.ok(told.includes("Allowed outlet title"));
  assert.equal(told.includes("Headline-only"), false);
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
    summary: { headline: "Cricketers speak out regarding the sandpaper incident", summary: [], differences: [] },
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
  }, new Set());
  assert.equal(calls, 0);
  assert.equal(chosen?.photo.src, kept.src);
});

await check("a rejected file is never chosen", async () => {
  const lib = emptyLibrary();
  const bad = photo({ src: "https://example/bad.jpg", subject: "Kerch Bridge", title: "Kerch Bridge" });
  const next = photo({ src: "https://example/next.jpg", subject: "Kerch Bridge", title: "Kerch Bridge from the east" });
  lib.proven[subjectKey("Kerch Bridge")] = bad;
  lib.rejected[subjectKey("Kerch Bridge")] = [fileKey(bad.src)];
  const chosen = await chooseListed(["Kerch Bridge"], lib, async () => [bad, next], new Set());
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
  const again = await chooseListed(["Kerch Bridge"], lib, async () => [small], new Set());
  assert.equal(again, null);
  // It stays on its own story, edition after edition.
  assert.equal(lib.holding.s?.photo.src, small.src);
  assert.equal(heldBlocked(lib, "Kerch Bridge", small, new Set()), false);
  assert.equal(blocked(lib, "Kerch Bridge", small, new Set()), true);
});

await check("a held pool photo is never marked shown once nor proven, and old marks on pool files are freed", () => {
  const pooled = photo({ src: "https://example/Craters_of_the_Moon.jpg", subject: "United States", title: "Craters of the Moon", originalWidth: 600, originalHeight: 400, taken: 2004, standIn: true, related: true });
  const lib = emptyLibrary();
  lib.holding.s = { subject: "United States", photo: pooled, at: NOW.toISOString() };
  settle(lib, [], new Set(["s"]), NOW, () => false);
  assert.equal(lib.once[subjectKey("United States")], undefined);
  assert.equal(lib.proven[subjectKey("United States")], undefined);
  assert.equal(blocked(lib, "United States", pooled, new Set()), false);
  lib.once[subjectKey("United States")] = [fileKey(pooled.src), "event.jpg"];
  lib.proven.perth = { ...pooled, subject: "Perth" };
  assert.equal(freeStandIns(lib, new Set([fileKey(pooled.src)])), 2);
  assert.deepEqual(lib.once[subjectKey("United States")], ["event.jpg"]);
  assert.equal(lib.proven.perth, undefined);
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
  const chosen = await chooseListed(["Kerch Bridge"], lib, async () => [pic], new Set());
  assert.equal(chosen, null);
});

await check("the rule-based picker's choices are dropped, its flags are kept", () => {
  const lib = loadLibrary({
    version: 1,
    proven: { "danes": bridge },
    rejected: { "*": ["deer.jpg"] },
    once: {},
    holding: { s: { subject: "Danes", photo: bridge, at: NOW.toISOString() } },
  });
  assert.deepEqual(lib.proven, {});
  assert.deepEqual(lib.holding, {});
  assert.deepEqual(lib.rejected["*"], ["deer.jpg"]);
});

await check("a photo held from before the strict picks is chosen again", () => {
  const lib = loadLibrary({
    version: 2,
    proven: {},
    rejected: {},
    once: {},
    holding: {
      early: { subject: "Home Alone", photo: bridge, at: "2026-11-21T00:22:41Z" },
      later: { subject: "Kerch Bridge", photo: bridge, at: "2026-11-21T01:47:00Z" },
    },
  });
  assert.equal(lib.holding.early, undefined);
  assert.equal(lib.holding.later?.subject, "Kerch Bridge");
});

await check("a version 2 library drops its shown-once files and keeps its flags; version 3 keeps both", () => {
  const saved = { proven: {}, rejected: { "*": ["deer.jpg"] }, once: { "kerch bridge": ["small.jpg"] }, holding: {} };
  const old = loadLibrary({ ...saved, version: 2 });
  assert.deepEqual(old.once, {});
  assert.deepEqual(old.rejected["*"], ["deer.jpg"]);
  assert.deepEqual(loadLibrary({ ...saved, version: 3 }).once["kerch bridge"], ["small.jpg"]);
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

await check("a permitted source's article comes from its feed, and only for a source with full-text permission", async () => {
  const para = "A paragraph of the article with enough words to count as body text for the writer.";
  const xml = `<rss><channel><item><title>T</title><link>https://feed.example/a?utm_source=rss</link>
<description>Short lede</description>
<content:encoded><![CDATA[<p>${para} One.</p><p>${para} Two.</p><p>${para} Three.</p>]]></content:encoded>
</item></channel></rss>`;
  assert.equal(JSON.stringify(parseFeed(xml)).includes("Three"), false);
  rememberFeedArticles(feedBodies(xml));
  const item = (allowed: boolean) => ({ url: "https://feed.example/a", source: { full_text_allowed: allowed } }) as unknown as Item;
  assert.match((await fetchArticle(item(true))) ?? "", /One\.[\s\S]*Three\./);
  assert.equal(await fetchArticle(item(false)), null);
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

await check("picture machines' work merges: each story's photo from its own machine, flags from any", async () => {
  const dir = await mkdtemp(join(tmpdir(), "smp-merge-"));
  const base = emptyLibrary();
  const at = "2026-11-21T12:00:00Z";
  base.holding = { aaa: { subject: "Kerch Bridge", photo: bridge, at }, bbb: { subject: "the Earth", photo: earth, at } };
  base.proven = { "kerch bridge": bridge };
  await writeFile(join(dir, "base.json"), JSON.stringify(base));
  // Machine 0 owns aaa: a flag there rejected the bridge and dropped the hold. Machine 1 owns bbb and still holds the Earth.
  const zero: PhotoLibrary = structuredClone(base);
  delete zero.holding.aaa;
  delete zero.proven["kerch bridge"];
  zero.rejected["kerch bridge"] = [fileKey(bridge.src)];
  const one: PhotoLibrary = structuredClone(base);
  delete one.holding.aaa;
  for (const [n, lib, owned] of [[0, zero, ["aaa"]], [1, one, ["bbb"]]] as const) {
    await mkdir(join(dir, "work", `shard-${n}`), { recursive: true });
    await writeFile(join(dir, "work", `shard-${n}`, "photo-library.json"), JSON.stringify(lib));
    await writeFile(join(dir, "work", `shard-${n}`, "result.json"), JSON.stringify({ owned, counts: { event: 1, broad: 0, elsewhere: 0 }, model: { calls: 2, ms: 1000 } }));
  }
  const shards = await mergePictureWork(join(dir, "work"), join(dir, "cache.json"), join(dir, "base.json"), NOW);
  const merged = loadLibrary(JSON.parse(await readFile(join(dir, "base.json"), "utf8")));
  assert.equal(shards.length, 2);
  assert.deepEqual(Object.keys(merged.holding), ["bbb"]);
  assert.equal(merged.proven["kerch bridge"], undefined);
  assert.deepEqual(merged.rejected["kerch bridge"], [fileKey(bridge.src)]);
});

await check("a pool photo named for an event (a vigil, flags at half-mast) is never offered or kept, unless the pool is that event", async () => {
  const parliament = { subject: "New Zealand Parliament", categories: [], looks: "a photo of New Zealand's Parliament" };
  assert.ok(shotAtEvent("New Zealand-Norway Solidarity", parliament));
  assert.ok(shotAtEvent("New_Zealand_Parliament_buildings_with_flags_at_half-mast", parliament));
  assert.ok(!shotAtEvent("Beehive and Parliament House at night", parliament));
  assert.ok(!shotAtEvent("Climate rally in Sydney", { subject: "Rally", categories: [], looks: "a photo of a rally" }));
  // 22 Nov 2026: the wider Economy and Justice listings brought these in.
  const money = { subject: "Economy", categories: [], looks: "a photo of money, a wallet, a bank card or a bank" };
  assert.ok(shotAtEvent("9-11 victim red wallet", money));
  assert.ok(shotAtEvent("The trial of the anarchists in Chicago", { subject: "Justice", categories: [], looks: "a photo of a courtroom" }));
  assert.ok(!shotAtEvent("Australian banknotes in wallet", money));
  assert.ok(!shotAtEvent("Courtroon in Suekawa Memorial Hall", { subject: "Justice", categories: [], looks: "a photo of a courtroom" }));
  const nz = ladderPools(reports(["National MP Nicola Grigg takes medical leave", "Wellington MP takes leave"]), [], false).find((p) => p.subject === "New Zealand Parliament");
  assert.ok(nz, "NZ Parliament pool");
  assert.equal(await stillInPool(nz!, (src) => src.includes("Norway_Solidarity")), false);
  assert.equal(await stillInPool(nz!, (src) => src.includes("Beehive_and_Parliament_House_at_night")), true);
});

await check("a saved pool photo that is old, an archive print or a named person's poster is no longer offered", () => {
  const lab = { subject: "Science", categories: ["Laboratories"], looks: "a photo of a laboratory" };
  assert.ok(unfitTitle("A young man conducting an experiment in a chemical laborator Wellcome L0029503", lab));
  assert.ok(unfitTitle("76,606 College students and teachers will do war work this Summer in laboratories", lab));
  assert.ok(unfitTitle("Anthony_Albanese_poster_on_Illawarra_Road_Marrickville_April_2022", { subject: "Elections", categories: [], looks: "a photo of a ballot box or a polling place" }));
  assert.ok(!unfitTitle("Polling place in Tully, Queensland, 2025", { subject: "Elections", categories: [], looks: "a photo of a ballot box or a polling place" }));
  assert.ok(!unfitTitle("CSIRO laboratory in Canberra", lab));
});

await check("a country is never matched to a historical state, nor a surname to an obscure thing sharing it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wd-"));
  const cache = await ImageCache.open(join(dir, "cache.json"), NOW);
  const item = (id: string, label: string, description: string, links: number, types: string[], extra = {}) => ({ id, label, description, links, types, ...extra });
  cache.set("wd2:Poland", [
    item("Q36", "Poland", "country in Central Europe", 391, ["Q6256", "Q3624078"], { lat: 52, lon: 19 }),
    item("Q172107", "Polish–Lithuanian Commonwealth", "historical multinational monarchist state in Eastern Europe", 104, ["Q3024240", "Q3624078"], { lat: 52, lon: 21 }),
  ]);
  cache.set("wd2:Trump", [
    item("Q101352x", "Trump", "family name", 7, ["Q101352"]),
    item("Q1", "Trump", "pug owned by the English artist William Hogarth", 3, ["Q144"]),
  ]);
  cache.set("wd2:Myer", [item("Q2", "Myer", "Australian department store chain", 20, ["Q4830453"], { logo: "Myer logo.svg" }), item("Q3", "Myer", "family name", 5, ["Q101352"])]);
  const story = { ...reports(["Russian projectiles land in Poland in eastern Europe as Trump watches", "Shoppers flee Myer stores in Poland", "An artist sketches how Trump reacted"]), section: "world" } as Story;
  cache.set("wd2:Europe", []);
  for (const i of story.items) Object.assign(i, { source: { ai_input_allowed: false } });
  const found = (await storyEntities(story, cache)).map((e) => `${e.name}=${e.item.label}`);
  assert.ok(found.includes("Poland=Poland"), found.join("; "));
  assert.ok(!found.some((f) => f.startsWith("Trump=")), found.join("; "));
  assert.ok(found.includes("Myer=Myer"), found.join("; "));
});

if (failed) {
  console.error(`${failed} failed`);
  process.exitCode = 1;
} else {
  console.log("all image checks passed");
}
