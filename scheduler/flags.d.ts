export function fileKey(src: string): string;
export interface DeskFlag {
  story: string;
  file: string;
  when?: "next" | "now";
  title?: string;
  section?: string;
  subject?: string;
}
export interface FlagNote {
  at: string;
  when: "next" | "now";
  story: string;
  title: string;
  section: string;
  subject: string;
  file: string;
}
export function takeFlags(body: unknown): { error: string } | { when: "next" | "now"; flags: DeskFlag[] };
export function mergeFlags(
  current: { about?: string; flags?: { story: string; file: string }[]; notes?: FlagNote[] },
  incoming: DeskFlag[],
): { about: string; flags: { story: string; file: string }[]; notes: FlagNote[] };
export function storiesFromHtml(html: string): { id: string; title: string; section: string; src: string; subject: string }[];
export function allowedEmail(email: string): boolean;
