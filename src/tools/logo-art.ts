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

/**
 * The masthead's background, drawn to sit quietly behind the logo and motto: fine flowing lines like a banknote's
 * engraving, a few in gold, and a faint globe of latitude and longitude lines on the right. Faded at the top and
 * bottom edges; scaled to cover the masthead and cropped from the middle on narrow screens.
 */
function mastheadSvg(): string {
  const W = 1920;
  const H = 160;
  const lines: string[] = [];
  for (let i = 0; i < 26; i++) {
    const points: string[] = [];
    for (let x = -20; x <= W + 20; x += 16) {
      const y = 4 + i * 6 + 20 * Math.sin(x / 270 + i * 0.16) + 9 * Math.sin(x / 101 - i * 0.31) + 4 * Math.sin(x / 47 + i * 0.7);
      points.push(`${x},${y.toFixed(1)}`);
    }
    const gold = i % 7 === 3;
    lines.push(`<polyline points="${points.join(" ")}" stroke="${gold ? GOLD : "#5C9EC0"}" stroke-opacity="${gold ? 0.3 : 0.17}" stroke-width="${gold ? 1.2 : 1}"/>`);
  }
  const gx = 1655;
  const gy = 92;
  const r = 128;
  const meridians = [0.18, 0.42, 0.64, 0.84, 1].map((k) => `<ellipse cx="${gx}" cy="${gy}" rx="${(r * k).toFixed(1)}" ry="${r}"/>`).join("");
  const parallels = [-0.66, -0.33, 0, 0.33, 0.66]
    .map((k) => {
      const y = gy + r * k;
      const half = r * Math.sqrt(1 - k * k);
      return `<line x1="${(gx - half).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(gx + half).toFixed(1)}" y2="${y.toFixed(1)}"/>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice">
<defs>
<linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.35"/><stop offset="0.3" stop-color="#fff"/><stop offset="0.75" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0.2"/></linearGradient>
<mask id="soft"><rect width="${W}" height="${H}" fill="url(#fade)"/></mask>
<radialGradient id="light" cx="0.5" cy="0.15" r="0.55"><stop offset="0" stop-color="#3E8AB4" stop-opacity="0.22"/><stop offset="1" stop-color="#3E8AB4" stop-opacity="0"/></radialGradient>
</defs>
<rect width="${W}" height="${H}" fill="url(#light)"/>
<g mask="url(#soft)" fill="none">
${lines.join("\n")}
<g stroke="#8CC0DB" stroke-opacity="0.3" stroke-width="1.2">${meridians}${parallels}<circle cx="${gx}" cy="${gy}" r="${r}" stroke="${GOLD}" stroke-opacity="0.45" stroke-width="1.6"/></g>
</g>
</svg>`;
}

/**
 * The "How this works" button's face: the masthead's engraved lines in close-set gold, fading
 * at both ends so the label sits in clear space; stretched to whatever size the button is.
 */
function buttonSvg(): string {
  const W = 240;
  const H = 48;
  const lines: string[] = [];
  for (let i = 0; i < 8; i++) {
    const points: string[] = [];
    for (let x = 0; x <= W; x += 4) {
      const y = 3 + i * 6 + 2.2 * Math.sin(x / 30 + i * 0.5) + 0.8 * Math.sin(x / 11 - i * 0.4);
      points.push(`${x},${y.toFixed(1)}`);
    }
    lines.push(`<polyline points="${points.join(" ")}"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" preserveAspectRatio="none">
<defs>
<linearGradient id="ends" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff"/><stop offset="0.3" stop-color="#fff" stop-opacity="0.1"/><stop offset="0.7" stop-color="#fff" stop-opacity="0.1"/><stop offset="1" stop-color="#fff"/></linearGradient>
<mask id="clear"><rect width="${W}" height="${H}" fill="url(#ends)"/></mask>
</defs>
<g mask="url(#clear)" fill="none" stroke="${GOLD}" stroke-opacity="0.45" stroke-width="1.2">
${lines.join("\n")}
</g>
</svg>`;
}

await writeFile("assets/masthead-art.svg", mastheadSvg());
await writeFile("assets/how-art.svg", buttonSvg());
await writeFile("assets/smp-news-logo.svg", logoSvg());
await writeFile("assets/favicon.svg", iconSvg());
// For the web app manifest and phones' home screens, which want a PNG.
await sharp(Buffer.from(iconSvg())).resize(512, 512).png().toFile("assets/icon-512.png");
console.log("assets/smp-news-logo.svg, assets/favicon.svg, assets/icon-512.png");
