/** What the model must return for one story (owner, 28 Nov 2026: about three paragraphs, plus real disagreements). */
export interface Citation {
  source: string;
  /** Summaries written before 28 Nov 2026 carry a quoted extract; it is no longer asked for or shown. */
  quote?: string;
}

export interface Claim {
  text: string;
  cites: Citation[];
}

export interface StorySummary {
  headline: string;
  summary: Claim[];
  differences: Claim[];
}

export const CLAIM_LISTS = ["summary", "differences"] as const;
export type ClaimList = (typeof CLAIM_LISTS)[number];

const claimSchema = {
  type: "object",
  properties: {
    text: { type: "string" },
    sources: { type: "array", minItems: 1, maxItems: 4, items: { type: "string" } },
  },
  required: ["text", "sources"],
} as const;

/** JSON schema passed to the model as its required output format. */
export const SUMMARY_JSON_SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string" },
    // No maxItems: Gemini rejects the whole schema above about 6 here. validate.ts trims to summarySentences() instead.
    summary: { type: "array", minItems: 1, items: claimSchema },
    differences: { type: "array", minItems: 0, maxItems: 2, items: claimSchema },
  },
  required: ["headline", "summary", "differences"],
} as const;
