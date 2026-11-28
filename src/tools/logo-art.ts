/**
 * Draws the S.M.P. News logo and icon in the S.M.P. family style (`00_NSR_Branding/Brand_Notes.md`): a navy rounded
 * tile, steel-blue symbol and one gold accent. The symbol is two overlapping pages, the left and right sources, with
 * their shared middle in gold. The lettering is turned into outlines from open-licence (OFL) Google fonts, so it
 * looks the same on every device. Run once after a change and commit the files:
 *   npx tsx src/tools/logo-art.ts
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
// @ts-expect-error fontkit ships no types
import * as fontkit from "fontkit";
import sharp from "sharp";

const FONTS = ".cache/fonts";
const SOURCES = {
  serif: "https://github.com/google/fonts/raw/main/ofl/playfairdisplay/PlayfairDisplay%5Bwght%5D.ttf",
  sans: "https://github.com/google/fonts/raw/main/ofl/inter/Inter%5Bopsz,wght%5D.ttf",
};
const NAVY = "#162939";

async function font(name: keyof typeof SOURCES, axes: Record<string, number>): Promise<any> {
  const file = `${FONTS}/${name}.ttf`;
  if (!existsSync(file)) {
    await mkdir(FONTS, { recursive: true });
    const res = await fetch(SOURCES[name]);
    if (!res.ok) throw new Error(`${SOURCES[name]}: ${res.status}`);
    await writeFile(file, Buffer.from(await res.arrayBuffer()));
  }
  return fontkit.openSync(file).getVariation(axes);
}

/** A line of text as one SVG path, its left edge at x and baseline at y; `track` adds space between letters (em). */
function outline(f: any, text: string, x: number, y: number, size: number, track = 0): { d: string; width: number } {
  const run = f.layout(text);
  const scale = size / f.unitsPerEm;
  let pen = 0;
  const parts: string[] = [];
  run.glyphs.forEach((glyph: any, i: number) => {
    const path = glyph.path.scale(scale, -scale).translate(x + pen, y);
    parts.push(path.toSVG());
    pen += run.positions[i].xAdvance * scale + (i < run.glyphs.length - 1 ? track * size : 0);
  });
  return { d: parts.join(""), width: pen };
}

const TILE_DEFS = `<linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1D3A4D"/><stop offset="1" stop-color="${NAVY}"/></linearGradient>
<radialGradient id="page" cx="0.3" cy="0.25" r="1"><stop offset="0" stop-color="#8CC0DB"/><stop offset="0.45" stop-color="#3E8AB4"/><stop offset="1" stop-color="#2E6E93"/></radialGradient>
<linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#D9C08A"/><stop offset="0.55" stop-color="#B8A37C"/><stop offset="1" stop-color="#936C1C"/></linearGradient>`;

const LEFT = `<rect x="86" y="140" width="208" height="256" rx="26" transform="rotate(-4 190 268)"/>`;
const RIGHT = `<rect x="218" y="120" width="208" height="256" rx="26" transform="rotate(4 322 248)"/>`;

/** The icon on a 512 grid: a tile and two overlapping pages, the overlap gold. `lines` adds the pages' text lines. */
function icon(lines: boolean): string {
  const rows = (x: number, y: number, angle: number, cx: number, cy: number) =>
    `<g transform="rotate(${angle} ${cx} ${cy})" fill="#DCEBF3" opacity="0.55">${[0, 1, 2, 3].map((n) => `<rect x="${x}" y="${y + n * 40}" width="${n === 3 ? 34 : 54}" height="14" rx="7"/>`).join("")}</g>`;
  return `<rect x="16" y="16" width="480" height="480" rx="112" fill="url(#tile)"/>
<g fill="url(#page)">${LEFT}${RIGHT}</g>
<g fill="url(#gold)" clip-path="url(#left-page)">${RIGHT}</g>
<g fill="none" stroke="${NAVY}" stroke-width="10">${LEFT}${RIGHT}</g>
${lines ? rows(116, 200, -4, 190, 268) + rows(344, 180, 4, 322, 248) : ""}
<circle cx="412" cy="136" r="24" fill="url(#gold)" stroke="${NAVY}" stroke-width="9"/>`;
}

function iconSvg(lines: boolean, size = 512): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}">
<defs>${TILE_DEFS}<clipPath id="left-page">${LEFT}</clipPath></defs>
${icon(lines)}
</svg>`;
}

const serif = await font("serif", { wght: 700 });
const sans = await font("sans", { wght: 650, opsz: 14 });

/** The masthead logo, for dark backgrounds: the icon, then "THE" in small gold capitals over "SMP News". */
function logoSvg(): string {
  const H = 120;
  const gap = 22;
  const textX = H + gap;
  const the = outline(sans, "THE", textX + 3, 34, 22, 0.32);
  const name = outline(serif, "SMP News", textX, 106, 76);
  const rule = { x: textX + the.width + 14, w: Math.max(0, name.width - the.width - 18) };
  const width = Math.ceil(textX + Math.max(the.width, name.width) + 6);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${H}" width="${width}" height="${H}">
<defs>${TILE_DEFS}<clipPath id="left-page">${LEFT}</clipPath>
<linearGradient id="rule" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#D9C08A"/><stop offset="1" stop-color="#D9C08A" stop-opacity="0"/></linearGradient></defs>
<g transform="scale(${H / 512})">${icon(true)}</g>
<path d="${the.d}" fill="#D9C08A"/>
<rect x="${rule.x.toFixed(1)}" y="25" width="${rule.w.toFixed(1)}" height="2" fill="url(#rule)"/>
<path d="${name.d}" fill="#FFFFFF"/>
</svg>`;
}

await writeFile("assets/smp-news-logo.svg", logoSvg());
await writeFile("assets/favicon.svg", iconSvg(true));
// For the web app manifest and phones' home screens, which want a PNG.
await sharp(Buffer.from(iconSvg(true))).resize(512, 512).png().toFile("assets/icon-512.png");
console.log("assets/smp-news-logo.svg, assets/favicon.svg, assets/icon-512.png");
