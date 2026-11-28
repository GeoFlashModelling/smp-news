/**
 * Draws the front-page panel backgrounds (quiz, Daily Chuckle, On this day): a starburst with sparkles and one glossy
 * picture in the top-right corner, where the panel's text leaves room. Run once after a change and commit the images:
 *   npx tsx src/tools/panel-art.ts
 */
import sharp from "sharp";

let W = 1200;
let H = 900;
/** Where the rays meet: the picture sits here, top right, so a panel cropped from the right still shows it. */
let FX = 960;
let FY = 185;
const OUTLINE = "#2a0b45";

interface Theme {
  name: string;
  /** Canvas and ray centre, when not the 1200×900 panel. */
  frame?: { w: number; h: number; fx: number; fy: number };
  centre: string;
  middle: string;
  edge: string;
  glow: string;
  sparkle: string[];
  picture: string;
  floaters: (rand: () => number) => string;
}

function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rays(count: number): string {
  const wedges: string[] = [];
  for (let i = 0; i < count; i += 2) {
    const a = (i / count) * Math.PI * 2;
    const b = ((i + 1) / count) * Math.PI * 2;
    const r = 1600;
    wedges.push(`M${FX},${FY} L${FX + r * Math.cos(a)},${FY + r * Math.sin(a)} L${FX + r * Math.cos(b)},${FY + r * Math.sin(b)} Z`);
  }
  return `<path d="${wedges.join(" ")}" fill="url(#rays)"/>`;
}

function sparkle(x: number, y: number, s: number, colour: string, opacity: number): string {
  const k = s * 0.18;
  return `<path transform="translate(${x.toFixed(1)} ${y.toFixed(1)})" d="M0,${-s} Q${k},${-k} ${s},0 Q${k},${k} 0,${s} Q${-k},${k} ${-s},0 Q${-k},${-k} 0,${-s} Z" fill="${colour}" opacity="${opacity.toFixed(2)}"/>`;
}

function sky(theme: Theme, rand: () => number): string {
  const out: string[] = [];
  for (let i = 0; i < 14; i++) {
    out.push(`<circle cx="${(rand() * W).toFixed(0)}" cy="${(rand() * H).toFixed(0)}" r="${(30 + rand() * 70).toFixed(0)}" fill="${theme.sparkle[i % theme.sparkle.length]}" opacity="${(0.05 + rand() * 0.08).toFixed(2)}" filter="url(#soft)"/>`);
  }
  for (let i = 0; i < 90; i++) out.push(`<circle cx="${(rand() * W).toFixed(0)}" cy="${(rand() * H).toFixed(0)}" r="${(1 + rand() * 2.6).toFixed(1)}" fill="#fff" opacity="${(0.35 + rand() * 0.6).toFixed(2)}"/>`);
  for (let i = 0; i < 34; i++) {
    const colour = theme.sparkle[Math.floor(rand() * theme.sparkle.length)]!;
    out.push(sparkle(rand() * W, rand() * H, 7 + rand() * (i < 8 ? 30 : 16), colour, 0.55 + rand() * 0.45));
  }
  return out.join("");
}

function defs(theme: Theme): string {
  return `<defs>
<radialGradient id="bg" cx="${FX}" cy="${FY}" r="1250" gradientUnits="userSpaceOnUse">
  <stop offset="0" stop-color="${theme.centre}"/><stop offset="0.42" stop-color="${theme.middle}"/><stop offset="1" stop-color="${theme.edge}"/>
</radialGradient>
<radialGradient id="rays" cx="${FX}" cy="${FY}" r="1100" gradientUnits="userSpaceOnUse">
  <stop offset="0" stop-color="#fff" stop-opacity="0.34"/><stop offset="0.55" stop-color="#fff" stop-opacity="0.08"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
</radialGradient>
<radialGradient id="glow"><stop offset="0" stop-color="${theme.glow}" stop-opacity="0.85"/><stop offset="0.45" stop-color="${theme.glow}" stop-opacity="0.3"/><stop offset="1" stop-color="${theme.glow}" stop-opacity="0"/></radialGradient>
<linearGradient id="gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff7b0"/><stop offset="0.35" stop-color="#ffd02e"/><stop offset="0.75" stop-color="#ffa412"/><stop offset="1" stop-color="#ff7a00"/></linearGradient>
<linearGradient id="shine" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.85"/><stop offset="0.4" stop-color="#fff" stop-opacity="0"/></linearGradient>
<linearGradient id="card" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e4dcff"/></linearGradient>
<linearGradient id="metal" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#8d93a8"/><stop offset="0.45" stop-color="#eef0f6"/><stop offset="1" stop-color="#6c7288"/></linearGradient>
<radialGradient id="bulb" cx="0.4" cy="0.35" r="0.7"><stop offset="0" stop-color="#fffde8"/><stop offset="0.5" stop-color="#ffe14a"/><stop offset="1" stop-color="#f59e0b"/></radialGradient>
<radialGradient id="face" cx="0.4" cy="0.35" r="0.75"><stop offset="0" stop-color="#fff3a0"/><stop offset="0.55" stop-color="#ffcc22"/><stop offset="1" stop-color="#f08a00"/></radialGradient>
<linearGradient id="cloud" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="0.6" stop-color="#eef6ff"/><stop offset="1" stop-color="#b9d4f2"/></linearGradient>
<linearGradient id="tear" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d6f6ff"/><stop offset="1" stop-color="#3fa9f5"/></linearGradient>
<linearGradient id="glass" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#d8fbff" stop-opacity="0.55"/><stop offset="0.5" stop-color="#ffffff" stop-opacity="0.2"/><stop offset="1" stop-color="#9fe8ff" stop-opacity="0.5"/></linearGradient>
<filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="18"/></filter>
<filter id="shadow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur in="SourceAlpha" stdDeviation="10"/><feOffset dx="6" dy="12"/><feComponentTransfer><feFuncA type="linear" slope="0.45"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>
</defs>`;
}

/** Bold glossy lettering: a deep extrusion, a dark outline, a gold face and a shine across its top half. */
function glossyText(text: string, x: number, y: number, size: number, rotate = 0, face = "url(#gold)", depth = "#b34a00"): string {
  const font = `font-family="Arial Black, Impact, sans-serif" font-weight="900" font-size="${size}" text-anchor="middle"`;
  const steps = Math.round(size / 28);
  const extrude = Array.from({ length: steps }, (_, i) => `<text x="${x + i + 1}" y="${y + (i + 1) * 1.4}" ${font} fill="${depth}" stroke="${OUTLINE}" stroke-width="${size / 18}" stroke-linejoin="round">${text}</text>`).join("");
  return `<g transform="rotate(${rotate} ${x} ${y})" filter="url(#shadow)">${extrude}
<text x="${x}" y="${y}" ${font} fill="none" stroke="${OUTLINE}" stroke-width="${size / 18}" stroke-linejoin="round">${text}</text>
<text x="${x}" y="${y}" ${font} fill="${face}">${text}</text>
<text x="${x}" y="${y}" ${font} fill="url(#shine)">${text}</text></g>`;
}

function lightbulb(x: number, y: number, s: number): string {
  const beams = Array.from({ length: 9 }, (_, i) => {
    const a = (-150 + i * 30) * (Math.PI / 180);
    return `<line x1="${x + Math.cos(a) * 78 * s}" y1="${y + Math.sin(a) * 78 * s}" x2="${x + Math.cos(a) * 104 * s}" y2="${y + Math.sin(a) * 104 * s}" stroke="#fff3a6" stroke-width="${8 * s}" stroke-linecap="round"/>`;
  }).join("");
  return `<circle cx="${x}" cy="${y}" r="${150 * s}" fill="url(#glow)"/>${beams}
<g filter="url(#shadow)">
<path d="M${x - 58 * s},${y} a${58 * s},${58 * s} 0 1 1 ${116 * s},0 c0,${26 * s} ${-22 * s},${38 * s} ${-26 * s},${62 * s} h${-64 * s} c${-4 * s},${-24 * s} ${-26 * s},${-36 * s} ${-26 * s},${-62 * s} z" fill="url(#bulb)" stroke="${OUTLINE}" stroke-width="${7 * s}"/>
<path d="M${x - 18 * s},${y + 58 * s} v${-34 * s} l${9 * s},${-12 * s} l${9 * s},${12 * s} l${9 * s},${-12 * s} l${9 * s},${12 * s} v${34 * s}" fill="none" stroke="#c2410c" stroke-width="${5 * s}" stroke-linejoin="round"/>
<rect x="${x - 34 * s}" y="${y + 62 * s}" width="${68 * s}" height="${44 * s}" rx="${10 * s}" fill="url(#metal)" stroke="${OUTLINE}" stroke-width="${6 * s}"/>
<line x1="${x - 32 * s}" y1="${y + 77 * s}" x2="${x + 32 * s}" y2="${y + 77 * s}" stroke="${OUTLINE}" stroke-width="${4 * s}"/>
<line x1="${x - 32 * s}" y1="${y + 91 * s}" x2="${x + 32 * s}" y2="${y + 91 * s}" stroke="${OUTLINE}" stroke-width="${4 * s}"/>
<ellipse cx="${x - 22 * s}" cy="${y - 26 * s}" rx="${16 * s}" ry="${24 * s}" transform="rotate(30 ${x - 22 * s} ${y - 26 * s})" fill="#fff" opacity="0.75"/>
</g>`;
}

function tickBubble(x: number, y: number, s: number): string {
  return `<g filter="url(#shadow)" transform="rotate(8 ${x} ${y})">
<path d="M${x - 85 * s},${y - 60 * s} h${170 * s} a${34 * s},${34 * s} 0 0 1 ${34 * s},${34 * s} v${58 * s} a${34 * s},${34 * s} 0 0 1 ${-34 * s},${34 * s} h${-100 * s} l${-46 * s},${36 * s} l${8 * s},${-36 * s} h${-32 * s} a${34 * s},${34 * s} 0 0 1 ${-34 * s},${-34 * s} v${-58 * s} a${34 * s},${34 * s} 0 0 1 ${34 * s},${-34 * s} z" fill="url(#card)" stroke="${OUTLINE}" stroke-width="${7 * s}"/>
<path d="M${x - 40 * s},${y + 4 * s} l${30 * s},${28 * s} l${56 * s},${-62 * s}" fill="none" stroke="${OUTLINE}" stroke-width="${26 * s}" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M${x - 40 * s},${y + 4 * s} l${30 * s},${28 * s} l${56 * s},${-62 * s}" fill="none" stroke="#2bd46b" stroke-width="${15 * s}" stroke-linecap="round" stroke-linejoin="round"/>
</g>`;
}

function laughingFace(x: number, y: number, r: number): string {
  const s = r / 130;
  const eye = (dx: number) => `<path d="M${x + (dx - 34) * s},${y - 22 * s} q${34 * s},${-40 * s} ${68 * s},0" fill="none" stroke="#5a2400" stroke-width="${15 * s}" stroke-linecap="round"/>`;
  const tear = (dx: number, flip: number) => `<path d="M${x + dx * s},${y - 6 * s} c${flip * 30 * s},${22 * s} ${flip * 44 * s},${50 * s} ${flip * 24 * s},${70 * s} c${flip * -16 * s},${16 * s} ${flip * -44 * s},${4 * s} ${flip * -38 * s},${-24 * s} c${flip * 2 * s},${-14 * s} ${flip * 8 * s},${-30 * s} ${flip * 14 * s},${-46 * s} z" fill="url(#tear)" stroke="${OUTLINE}" stroke-width="${5 * s}"/>`;
  return `<circle cx="${x}" cy="${y}" r="${r * 1.35}" fill="url(#glow)"/>
<g filter="url(#shadow)" transform="rotate(-10 ${x} ${y})">
<circle cx="${x}" cy="${y}" r="${r}" fill="url(#face)" stroke="${OUTLINE}" stroke-width="${8 * s}"/>
${eye(-42)}${eye(42)}
<path d="M${x - 78 * s},${y + 18 * s} h${156 * s} q0,${92 * s} ${-78 * s},${92 * s} q${-78 * s},0 ${-78 * s},${-92 * s} z" fill="#6b1500" stroke="${OUTLINE}" stroke-width="${7 * s}" stroke-linejoin="round"/>
<path d="M${x - 70 * s},${y + 22 * s} h${140 * s} v${16 * s} h${-140 * s} z" fill="#fff"/>
<ellipse cx="${x}" cy="${y + 88 * s}" rx="${40 * s}" ry="${20 * s}" fill="#ff6b8a"/>
${tear(-112, -1)}${tear(112, 1)}
<ellipse cx="${x - 52 * s}" cy="${y - 70 * s}" rx="${34 * s}" ry="${18 * s}" transform="rotate(-30 ${x - 52 * s} ${y - 70 * s})" fill="#fff" opacity="0.7"/>
</g>`;
}

function hourglass(x: number, y: number, s: number): string {
  const top = y - 120 * s;
  const bottom = y + 120 * s;
  return `<circle cx="${x}" cy="${y}" r="${170 * s}" fill="url(#glow)"/>
<g filter="url(#shadow)" transform="rotate(12 ${x} ${y})">
<path d="M${x - 70 * s},${top + 14 * s} C${x - 70 * s},${y - 40 * s} ${x - 12 * s},${y - 18 * s} ${x - 12 * s},${y} C${x - 12 * s},${y + 18 * s} ${x - 70 * s},${y + 40 * s} ${x - 70 * s},${bottom - 14 * s} H${x + 70 * s} C${x + 70 * s},${y + 40 * s} ${x + 12 * s},${y + 18 * s} ${x + 12 * s},${y} C${x + 12 * s},${y - 18 * s} ${x + 70 * s},${y - 40 * s} ${x + 70 * s},${top + 14 * s} Z" fill="url(#glass)" stroke="${OUTLINE}" stroke-width="${7 * s}"/>
<path d="M${x - 46 * s},${y - 62 * s} Q${x},${y - 50 * s} ${x + 46 * s},${y - 62 * s} C${x + 30 * s},${y - 30 * s} ${x + 8 * s},${y - 16 * s} ${x},${y - 6 * s} C${x - 8 * s},${y - 16 * s} ${x - 30 * s},${y - 30 * s} ${x - 46 * s},${y - 62 * s} Z" fill="url(#gold)"/>
<line x1="${x}" y1="${y - 6 * s}" x2="${x}" y2="${y + 70 * s}" stroke="#ffc21a" stroke-width="${4 * s}"/>
<path d="M${x - 64 * s},${bottom - 16 * s} C${x - 50 * s},${y + 60 * s} ${x - 10 * s},${y + 44 * s} ${x},${y + 42 * s} C${x + 10 * s},${y + 44 * s} ${x + 50 * s},${y + 60 * s} ${x + 64 * s},${bottom - 16 * s} Z" fill="url(#gold)" stroke="#b34a00" stroke-width="${3 * s}"/>
<rect x="${x - 92 * s}" y="${top - 12 * s}" width="${184 * s}" height="${30 * s}" rx="${12 * s}" fill="url(#gold)" stroke="${OUTLINE}" stroke-width="${7 * s}"/>
<rect x="${x - 92 * s}" y="${bottom - 18 * s}" width="${184 * s}" height="${30 * s}" rx="${12 * s}" fill="url(#gold)" stroke="${OUTLINE}" stroke-width="${7 * s}"/>
<path d="M${x - 50 * s},${top + 30 * s} q${-8 * s},${50 * s} ${22 * s},${80 * s}" fill="none" stroke="#fff" stroke-width="${8 * s}" stroke-linecap="round" opacity="0.7"/>
</g>`;
}

function calendar(x: number, y: number, s: number): string {
  const cells: string[] = [];
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 4; col++) {
      const cx = x - 72 * s + col * 40 * s;
      const cy = y - 8 * s + row * 36 * s;
      const today = row === 1 && col === 2;
      cells.push(today ? `<circle cx="${cx + 13 * s}" cy="${cy + 12 * s}" r="${20 * s}" fill="url(#gold)" stroke="${OUTLINE}" stroke-width="${5 * s}"/>` : `<rect x="${cx}" y="${cy}" width="${26 * s}" height="${24 * s}" rx="${5 * s}" fill="#c9d6ea"/>`);
    }
  return `<g filter="url(#shadow)" transform="rotate(-10 ${x} ${y})">
<rect x="${x - 100 * s}" y="${y - 100 * s}" width="${200 * s}" height="${210 * s}" rx="${22 * s}" fill="url(#card)" stroke="${OUTLINE}" stroke-width="${7 * s}"/>
<path d="M${x - 100 * s},${y - 40 * s} v${-38 * s} a${22 * s},${22 * s} 0 0 1 ${22 * s},${-22 * s} h${156 * s} a${22 * s},${22 * s} 0 0 1 ${22 * s},${22 * s} v${38 * s} z" fill="#ef4444" stroke="${OUTLINE}" stroke-width="${7 * s}"/>
<rect x="${x - 58 * s}" y="${y - 122 * s}" width="${18 * s}" height="${44 * s}" rx="${9 * s}" fill="url(#metal)" stroke="${OUTLINE}" stroke-width="${5 * s}"/>
<rect x="${x + 40 * s}" y="${y - 122 * s}" width="${18 * s}" height="${44 * s}" rx="${9 * s}" fill="url(#metal)" stroke="${OUTLINE}" stroke-width="${5 * s}"/>
${cells.join("")}
</g>`;
}

const SKY_LINE = "#0b1f45";

function sun(x: number, y: number, r: number): string {
  const spikes = Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2;
    const side = (Math.PI / 12) * 0.55;
    const p = (angle: number, d: number) => `${(x + Math.cos(angle) * d).toFixed(1)},${(y + Math.sin(angle) * d).toFixed(1)}`;
    return `M${p(a - side, r * 1.12)} L${p(a, r * 1.62)} L${p(a + side, r * 1.12)} Z`;
  }).join(" ");
  return `<circle cx="${x}" cy="${y}" r="${r * 2.3}" fill="url(#glow)"/>
<g filter="url(#shadow)">
<path d="${spikes}" fill="url(#gold)" stroke="${SKY_LINE}" stroke-width="${r * 0.07}" stroke-linejoin="round"/>
<circle cx="${x}" cy="${y}" r="${r}" fill="url(#face)" stroke="${SKY_LINE}" stroke-width="${r * 0.08}"/>
<ellipse cx="${x - r * 0.38}" cy="${y - r * 0.44}" rx="${r * 0.34}" ry="${r * 0.18}" transform="rotate(-30 ${x - r * 0.38} ${y - r * 0.44})" fill="#fff" opacity="0.75"/>
</g>`;
}

/** A puffy cloud: its outline is the same circles drawn larger in navy underneath. */
function cloud(x: number, y: number, s: number): string {
  const puffs: [number, number, number][] = [[-95, 22, 58], [-40, -18, 78], [42, -34, 92], [118, 4, 66], [10, 30, 70], [-130, 40, 40], [160, 40, 42]];
  const at = (sign: number) => puffs.map(([dx, dy, r]) => `<circle cx="${x + dx * s}" cy="${y + dy * s}" r="${(r + sign) * s}"/>`).join("");
  return `<g filter="url(#shadow)">
<g fill="${SKY_LINE}">${at(8)}<rect x="${x - 138 * s}" y="${y + 30 * s}" width="${306 * s}" height="${58 * s}" rx="${29 * s}"/></g>
<g fill="url(#cloud)">${at(0)}<rect x="${x - 132 * s}" y="${y + 36 * s}" width="${294 * s}" height="${46 * s}" rx="${23 * s}"/></g>
<ellipse cx="${x + 10 * s}" cy="${y - 70 * s}" rx="${50 * s}" ry="${20 * s}" fill="#fff" opacity="0.8"/>
</g>`;
}

function raindrops(x: number, y: number, s: number): string {
  return [[-80, 0], [0, 22], [80, 0]]
    .map(([dx, dy]) => {
      const cx = x + dx! * s;
      const cy = y + dy! * s;
      return `<path d="M${cx},${cy - 30 * s} C${cx + 6 * s},${cy - 14 * s} ${cx + 20 * s},${cy} ${cx + 20 * s},${cy + 12 * s} A${20 * s},${20 * s} 0 0 1 ${cx - 20 * s},${cy + 12 * s} C${cx - 20 * s},${cy} ${cx - 6 * s},${cy - 14 * s} ${cx},${cy - 30 * s} Z" fill="url(#tear)" stroke="${SKY_LINE}" stroke-width="${5 * s}" transform="rotate(14 ${cx} ${cy})"/>`;
    })
    .join("");
}

function bolt(x: number, y: number, s: number): string {
  return `<path d="M${x + 14 * s},${y - 60 * s} L${x - 30 * s},${y + 8 * s} L${x - 2 * s},${y + 8 * s} L${x - 20 * s},${y + 62 * s} L${x + 34 * s},${y - 12 * s} L${x + 6 * s},${y - 12 * s} Z" fill="url(#gold)" stroke="${SKY_LINE}" stroke-width="${6 * s}" stroke-linejoin="round" filter="url(#shadow)"/>`;
}

/** Temperatures scattered across the left of a wide banner, one to a cell of a loose grid. */
function floatingTemps(rand: () => number, words: string[], colours: string[]): string {
  const out: string[] = [];
  const cols = 7;
  for (let i = 0; i < cols * 2; i++) {
    const x = 60 + (i % cols) * ((W * 0.72) / cols) + rand() * 80;
    const y = 150 + Math.floor(i / cols) * 300 + rand() * 120;
    out.push(`<text x="${x.toFixed(0)}" y="${y.toFixed(0)}" transform="rotate(${(rand() * 30 - 15).toFixed(0)} ${x.toFixed(0)} ${y.toFixed(0)})" font-family="Arial Black, Impact, sans-serif" font-size="${(60 + rand() * 50).toFixed(0)}" fill="${colours[i % colours.length]}" opacity="${(0.12 + rand() * 0.12).toFixed(2)}">${words[Math.floor(rand() * words.length)]}</text>`);
  }
  return out.join("");
}

function floatingText(rand: () => number, words: string[], colours: string[], count: number): string {
  const out: string[] = [];
  // One word to a cell of a loose grid on the left, so they don't pile up.
  const cells = Array.from({ length: 12 }, (_, i) => i).sort(() => rand() - 0.5);
  for (let i = 0; i < count; i++) {
    const cell = cells[i % cells.length]!;
    const x = 40 + (cell % 3) * 210 + rand() * 60;
    const y = 150 + Math.floor(cell / 3) * 190 + rand() * 60;
    out.push(`<text x="${x.toFixed(0)}" y="${y.toFixed(0)}" transform="rotate(${(rand() * 50 - 25).toFixed(0)} ${x.toFixed(0)} ${y.toFixed(0)})" font-family="Arial Black, Impact, sans-serif" font-size="${(48 + rand() * 40).toFixed(0)}" fill="${colours[i % colours.length]}" opacity="${(0.16 + rand() * 0.16).toFixed(2)}">${words[i % words.length]}</text>`);
  }
  return out.join("");
}

const THEMES: Theme[] = [
  {
    name: "quiz-art",
    centre: "#9b4dff",
    middle: "#4b1aa3",
    edge: "#12073a",
    glow: "#ffd54a",
    sparkle: ["#ffe066", "#ffffff", "#ff8ad8", "#7fe7ff"],
    picture: glossyText("?", 915, 292, 320, -8) + lightbulb(1085, 218, 0.78) + tickBubble(1092, 74, 0.62),
    floaters: (rand) => floatingText(rand, ["?", "!", "?"], ["#ff8ad8", "#7fe7ff", "#ffe066"], 9),
  },
  {
    name: "chuckle-art",
    centre: "#ff7a45",
    middle: "#b3246f",
    edge: "#2a0730",
    glow: "#ffe066",
    sparkle: ["#ffe066", "#ffffff", "#ffb3d9", "#9ef0ff"],
    picture: laughingFace(1040, 215, 100) + glossyText("HA!", 1010, 92, 88, 8),
    floaters: (rand) => floatingText(rand, ["HA", "HA!", "HEE", "LOL"], ["#ffe066", "#ffffff", "#ffb3d9"], 9),
  },
  {
    name: "day-art",
    centre: "#2bc4e8",
    middle: "#145a9c",
    edge: "#06163a",
    glow: "#a8f6ff",
    sparkle: ["#ffe066", "#ffffff", "#a8f6ff", "#ffc2e8"],
    picture: calendar(885, 178, 0.85) + hourglass(1070, 170, 0.8),
    floaters: (rand) => floatingText(rand, ["1066", "1788", "1901", "1969", "2000"], ["#a8f6ff", "#ffffff", "#ffe066"], 7),
  },
  {
    // A wide banner for the weather strip: the picture stays in the top-right band above the day tiles.
    name: "weather-art",
    frame: { w: 2400, h: 600, fx: 2190, fy: 115 },
    centre: "#ffb547",
    middle: "#1f78c8",
    edge: "#071a3d",
    glow: "#ffe27a",
    sparkle: ["#ffe066", "#ffffff", "#9fe3ff", "#c9f1ff"],
    picture: sun(2250, 98, 62) + cloud(2085, 150, 0.62) + raindrops(2060, 222, 0.55) + bolt(2185, 222, 0.5),
    floaters: (rand) => floatingTemps(rand, ["32°", "18°", "25°", "°C", "40°", "12°"], ["#ffe066", "#ffffff", "#9fe3ff"]),
  },
];

for (const [n, theme] of THEMES.entries()) {
  ({ w: W, h: H, fx: FX, fy: FY } = theme.frame ?? { w: 1200, h: 900, fx: 960, fy: 185 });
  const rand = random(17 + n * 101);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
${defs(theme)}
<rect width="${W}" height="${H}" fill="url(#bg)"/>
${rays(32)}
<circle cx="${FX}" cy="${FY}" r="360" fill="url(#glow)"/>
${sky(theme, rand)}
${theme.floaters(rand)}
${theme.picture}
</svg>`;
  const out = `assets/${theme.name}.webp`;
  const info = await sharp(Buffer.from(svg)).webp({ quality: 80 }).toFile(out);
  console.log(`${out}: ${Math.round(info.size / 1024)} KB`);
}
