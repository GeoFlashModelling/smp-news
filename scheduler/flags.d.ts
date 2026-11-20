export function fileKey(src: string): string;
export function takeFlags(body: unknown): { error: string } | { when: "next" | "now"; flags: { story: string; file: string }[] };
export function mergeFlags(
  current: { about?: string; flags?: { story: string; file: string }[] },
  incoming: { story: string; file: string }[],
): { about: string; flags: { story: string; file: string }[] };
export function storiesFromHtml(html: string): { id: string; title: string; section: string; src: string; subject: string }[];
export function allowedEmail(email: string): boolean;
