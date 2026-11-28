/**
 * Draws the S.M.P. News masthead logo and icon. The logo is lettering only: "THE" in small gold capitals over
 * "SMP News". The icon (favicon, home screens) is the "S" of the same serif on the S.M.P. navy tile
 * (`00_NSR_Branding/Brand_Notes.md`) over a short gold rule. The lettering is turned into outlines from open-licence
 * (OFL) Google fonts, so it looks the same on every device. Run once after a change and commit the files:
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
const GOLD = "#D9C08A";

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

const serif = await font("serif", { wght: 700 });
const sans = await font("sans", { wght: 650, opsz: 14 });

/** The masthead logo, for dark backgrounds: "THE" in small gold capitals and a fading rule, over "SMP News". */
function logoSvg(): string {
  const H = 120;
  const the = outline(sans, "THE", 3, 34, 22, 0.32);
  const name = outline(serif, "SMP News", 0, 106, 76);
  const rule = { x: the.width + 14, w: Math.max(0, name.width - the.width - 18) };
  const width = Math.ceil(Math.max(the.width, name.width) + 6);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${H}" width="${width}" height="${H}">
<defs><linearGradient id="rule" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${GOLD}"/><stop offset="1" stop-color="${GOLD}" stop-opacity="0"/></linearGradient></defs>
<path d="${the.d}" fill="${GOLD}"/>
<rect x="${rule.x.toFixed(1)}" y="25" width="${rule.w.toFixed(1)}" height="2" fill="url(#rule)"/>
<path d="${name.d}" fill="#FFFFFF"/>
</svg>`;
}

/** The icon on a 512 grid: the logo's serif "S", centred on the navy tile, over a short gold rule. */
function iconSvg(): string {
  const size = 380;
  const glyph = serif.layout("S").glyphs[0];
  const scale = size / serif.unitsPerEm;
  const { minX, maxX, minY, maxY } = glyph.bbox;
  const x = 256 - ((minX + maxX) / 2) * scale;
  const baseline = 236 + ((maxY - minY) / 2) * scale + minY * scale;
  const s = outline(serif, "S", x, baseline, size);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
<defs><linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1D3A4D"/><stop offset="1" stop-color="${NAVY}"/></linearGradient></defs>
<rect x="16" y="16" width="480" height="480" rx="112" fill="url(#tile)"/>
<path d="${s.d}" fill="#FFFFFF"/>
<rect x="176" y="404" width="160" height="14" rx="3" fill="${GOLD}"/>
</svg>`;
}

await writeFile("assets/smp-news-logo.svg", logoSvg());
await writeFile("assets/favicon.svg", iconSvg());
// For the web app manifest and phones' home screens, which want a PNG.
await sharp(Buffer.from(iconSvg())).resize(512, 512).png().toFile("assets/icon-512.png");
console.log("assets/smp-news-logo.svg, assets/favicon.svg, assets/icon-512.png");
