import type { Story } from "../lib/stories.js";

/** Someone's death (owner, 10 Nov 2026): a searched photo of a person may be someone else, so a medical photo is shown instead. */
const DEATH = /\b(dies|died|has died|death of|dead at \d+|passes away|passed away|obituary|tributes? (flow|paid|pour))\b/i;
/** "Nation mourns Dai Henwood", "mourns the loss of": a person or a death, not "mourns 'race to the bottom'" or "mourns decline". */
const MOURNED = /\b[Mm]ourn(s|ed|ing)?\s+(?:[Tt]he\s+)?(?:[Dd]eath|[Ll]oss|[Pp]assing|(?:[Ff]or\s+)?\p{Lu}\p{Ll}+\s+\p{Lu}\p{Ll}+)/u;

/**
 * Medical photos for death stories, by cause; the last one is the default. Checked by eye: no people. A file is
 * shown once per edition, so every row needs several: two deaths on one picture machine (Fred Nile and Peter Fluck,
 * 22 Nov 2026) left the second with none, and so did two crash deaths with one ambulance (Whanganui and Cranbrook):
 * the publish run gives the files out again across all stories. A row's `region` files (keyed like `policeOf`) come first.
 */
const AMBULANCE = {
  WA: ["2017 Mercedes-Benz Sprinter (W 906) 313 CDI MWB van, St John Ambulance (2017-12-09).jpg"],
  NSW: ["NSW Ambulance Sprinter 316 CDI at Boolaroo.jpg", "NSW Ambulance Service Mercedes Benz Sprinter - Flickr - Highway Patrol Images.jpg", "NSW Ambulance 650.jpg"],
  NZ: ["2022 Hato Hone St John New Zealand Ambulance.jpg", "Wellington Free Ambulance 430.jpg"],
  QLD: ["QAS Bariatric Ambulance.jpg"],
  VIC: ["Ambulance Victoria Mercedes Benz Sprinter ambulance.jpg"],
  SA: ["SA Ambulance Service - Mercedes-Benz Sprinter (14260842401).jpg", "Adelaide ambulance.jpg"],
};
const MEDICAL: { match: RegExp; files: string[]; caption: string; region?: Record<string, string[]> }[] = [
  { match: /\binjur(y|ies|ed)\b|\bfall\b|\bfell\b|\bcrash(ed)?\b|\baccident\b|\bcollision\b|\bcollid(e|es|ed|ing)\b|\b(hit|run over) by (a |an )?(car|ute|truck|vehicle|train|bus)\b|\bdrown(s|ed|ing)?\b|\bstruck\b/i, files: Object.values(AMBULANCE).flat(), caption: "an ambulance", region: AMBULANCE },
  { match: /\bcancer\b|\btumou?r\b|\bleuka?emia\b|\blymphoma\b|\bmelanoma\b/i, files: ["Linear Accelerator - Elekta Compact model.jpg"], caption: "a radiotherapy machine" },
  { match: /\bheart\b|\bcardiac\b|\bstroke\b/i, files: ["Vital signs monitor display.jpg"], caption: "a hospital vital signs monitor" },
  { match: /./, files: ["Stethoscope-2.jpg", "Black Stethoscope.jpg", "2023 Stetoskop.jpg", "Doctors stethoscope 1.jpg", "Doctors stethoscope 2.jpg", "Littmann Stethoscope.jpg", "Medical stethoscope.jpg", "Stethoscope (24345163006).jpg", "My stethoscope.jpg", "Mystethoscope.jpg", "Stethoscope-ja-2019.jpg"], caption: "a stethoscope" },
];

/** "Man dead, another arrested", "Arrest after man's death", "One person killed in crash", "Woman found dead". */
const SOMEONE_DIED =
  /\b(man|woman|men|women|boy|girl|teen(ager)?s?|person|people|child(ren)?|baby|toddler|driver|rider|motorcyclist|cyclist|pedestrian|worker|swimmer|surfer|hiker|patient|resident|inmate|competitor|racer|jockey|climber|skier|diver|pilot|spectator|bushwalker|camper|fisherman|angler)('s)?\b[^.;:]{0,30}\b(dead|dies|died|killed|death)\b|\bfound dead\b|\bfatal(ly)?\b|\bdeath of (a|an) \w+/i;
/** Court stories keep their courthouse photo: an ambulance next to a trial would look like the scene. */
const COURT_CASE = /\b(trial|court|accused|charged|sentenced|jury|guilty|pleads?|inquest|coroner)\b/i;

const diedIn = (title: string) => DEATH.test(title) || MOURNED.test(title) || SOMEONE_DIED.test(title);

/** The headline readers see: the written one once it exists, otherwise the outlet headline. */
function shownHeadline(story: Story): string {
  return story.writeup?.summary?.headline || story.headline.title;
}

/** Whether the story is about someone's death: its headline, or most of its reports' titles, say so (and it isn't a court case). */
export function isDeathStory(story: Story): boolean {
  const shown = shownHeadline(story);
  const titles = story.items.slice(0, 5).map((i) => i.title);
  if (COURT_CASE.test(shown) || COURT_CASE.test(story.headline.title) || titles.filter((t) => COURT_CASE.test(t)).length * 2 > titles.length) return false;
  return diedIn(shown) || diedIn(story.headline.title) || titles.filter(diedIn).length * 2 > titles.length;
}

/**
 * A shooting, stabbing or murder. A stethoscope does not show that, so the story's picture is chosen like any other.
 * "Tehran reported shooting down a drone": bringing down a drone, missile or aircraft is not a shooting.
 */
const VIOLENT_DEATH = /\b(shootings?(?!\s+down?\b)|gunshots?|shot dead|stabbed|stabbing|murder(?:ed|s)?|homicides?)\b/i;
/** Only for a death: "alleged" or "attack" alone also fit politics and war, so they never make a story a crime. */
const ATTACK_DEATH = /\b(manslaughter|alleged(?:ly)?|bash(?:ed|ing)|assault(?:ed)?|(?<!\b(?:heart|asthma|panic|shark|dog|crocodile|croc|bear|snake) )attack(?:ed|s)?)\b/i;

const deathText = (story: Story) => [shownHeadline(story), story.headline.title, ...story.items.slice(0, 5).map((i) => `${i.title} ${i.summary ?? ""}`)].join(" ");

export function violentDeath(story: Story): boolean {
  return VIOLENT_DEATH.test(deathText(story));
}

/** A death from an attack or alleged crime ("man killed after alleged break and enter attack"), not a quiet one. */
export function attackDeath(story: Story): boolean {
  return violentDeath(story) || ATTACK_DEATH.test(deathText(story));
}

const NAME = String.raw`\p{Lu}[\p{L}'’.-]+(?:\s+(?:de|van|von|da|del|bin|al|le|la)?\s*\p{Lu}[\p{L}'’.-]+){1,3}`;
const NAME_BEFORE = new RegExp(String.raw`(${NAME})(?:,[^,]{1,80},)?\s+(?:dies|died|has died|passes away|passed away|dead at)\b`, "u");
const NAME_AFTER = new RegExp(String.raw`\bdeath of\b.*?(${NAME})`, "u");

/** The full name of the person a death headline is about ("Dai Henwood"), or null when it names nobody. */
export function deceasedName(title: string): string | null {
  const name = (title.match(NAME_BEFORE) ?? title.match(NAME_AFTER))?.[1] ?? null;
  // The run of capitals can start with a description ("New Zealand comedian Dai Henwood" → keep "Dai Henwood").
  return name ? name.split(/\s+/).slice(-3).join(" ").replace(/^(New|South|North|West|East|Zealand|Australian?|American|British) /, "") : null;
}

const STOP = new Set(["the", "and", "of", "in", "for", "from", "with", "who", "was", "has", "his", "her", "former", "born"]);

/**
 * Certain enough to show a famous person's own photo on news of their death (the article already has exactly their
 * full name): any age in the reports fits the birth year Wikipedia gives, and either the ages agree or the
 * description shares a describing word with the reports ("comedian", "actor").
 */
export function confirmedPerson(story: Story, description: string, now: Date): boolean {
  const text = story.items.slice(0, 5).map((i) => `${i.title} ${i.summary}`).join(" ").toLowerCase();
  const born = description.match(/(?:\bborn |\()(1[89]\d\d|20[0-2]\d)\b/);
  const age = text.match(/\b(?:dies at|died at|dead at|aged|age of) (\d{1,3})\b/);
  if (born && age) return Math.abs(now.getFullYear() - Number(born[1]) - Number(age[1])) <= 1;
  const words = description.toLowerCase().match(/\p{L}{4,}/gu) ?? [];
  return words.some((w) => !STOP.has(w) && new RegExp(`\\b${w}`).test(text));
}

/** The medical photo for a death story, by the cause its reports give. */
export function medicalPhoto(story: Story): { files: string[]; caption: string; region?: Record<string, string[]> } {
  const text = story.items.slice(0, 5).map((i) => `${i.title} ${i.summary}`).join(" ");
  return MEDICAL.find((m) => m.match.test(text))!;
}

/** The rows a death story tries in turn: its cause's, then the stethoscope once that row's files are all shown. */
export function medicalRows(story: Story): { files: string[]; caption: string; region?: Record<string, string[]> }[] {
  const row = medicalPhoto(story);
  const fallback = MEDICAL[MEDICAL.length - 1]!;
  return row === fallback ? [row] : [row, fallback];
}
