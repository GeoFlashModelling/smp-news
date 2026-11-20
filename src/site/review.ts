import { SECTION_LABELS } from "./html.js";
import { shownTitle, type Story } from "../lib/stories.js";

/** One pictured story, in the order the desk shows it. */
export interface ReviewStory {
  id: string;
  title: string;
  section: string;
  src: string;
  subject: string;
}

/**
 * Pictures a reader can see, front page first. The public file is review.json.
 * The desk reads it. Stories with only the section drawing are left out: there is no file to flag.
 */
export function reviewList(onFront: Story[], shown: Story[], updated: Date): { updated: string; stories: ReviewStory[] } {
  const stories: ReviewStory[] = [];
  const seen = new Set<string>();
  for (const story of [...onFront, ...shown]) {
    if (seen.has(story.id) || !story.photo?.src) continue;
    seen.add(story.id);
    stories.push({
      id: story.id,
      title: shownTitle(story),
      section: SECTION_LABELS[story.section],
      src: story.photo.src,
      subject: story.photo.subject,
    });
  }
  return { updated: updated.toISOString(), stories };
}
