// Loaf Achieved — a flour-dusted kitchen robot hoists its first sourdough.
// Pure Node 22 stdlib: a small SDF rasteriser paints a 1024x1024 PNG.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const W = 1024;
const H = 1024;
const px = new Float32Array(W * H * 3);

type Col = [number, number, number];
const C = (hex: string): Col => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a: Col, b: Col, t: number): Col => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

function blend(x: number, y: number, col: Col, alpha: number) {
  if (x < 0 || y < 0 || x >= W || y >= H || alpha <= 0) return;
  const i = (y * W + x) * 3;
  const a = clamp(alpha);
  px[i] = px[i] * (1 - a) + col[0] * a;
  px[i + 1] = px[i + 1] * (1 - a) + col[1] * a;
  px[i + 2] = px[i + 2] * (1 - a) + col[2] * a;
}

// Fill wherever dist(x,y) < 0, with one pixel of analytic anti-aliasing.
function fill(
  box: [number, number, number, number],
  dist: (x: number, y: number) => number,
  colour: Col | ((x: number, y: number) => Col),
  alpha = 1,
) {
  const x0 = Math.max(0, Math.floor(box[0]));
  const y0 = Math.max(0, Math.floor(box[1]));
  const x1 = Math.min(W - 1, Math.ceil(box[2]));
  const y1 = Math.min(H - 1, Math.ceil(box[3]));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = dist(x + 0.5, y + 0.5);
      if (d < 1) {
        const col = typeof colour === "function" ? colour(x, y) : colour;
        blend(x, y, col, alpha * clamp(0.5 - d));
      }
    }
  }
}

const rot = (x: number, y: number, cx: number, cy: number, deg: number) => {
  const r = (-deg * Math.PI) / 180;
  const dx = x - cx;
  const dy = y - cy;
  return [cx + dx * Math.cos(r) - dy * Math.sin(r), cy + dx * Math.sin(r) + dy * Math.cos(r)] as const;
};

// Signed distance to an ellipse (good approximation, fine for painting).
function ellD(x: number, y: number, cx: number, cy: number, rx: number, ry: number, deg = 0) {
  const [qx, qy] = deg ? rot(x, y, cx, cy, deg) : [x, y];
  const dx = (qx - cx) / rx;
  const dy = (qy - cy) / ry;
  const k = Math.hypot(dx, dy);
  return (k - 1) * Math.min(rx, ry);
}
function ellipse(cx: number, cy: number, rx: number, ry: number, colour: Col | ((x: number, y: number) => Col), alpha = 1, deg = 0) {
  const m = Math.max(rx, ry) + 3;
  fill([cx - m, cy - m, cx + m, cy + m], (x, y) => ellD(x, y, cx, cy, rx, ry, deg), colour, alpha);
}
function circle(cx: number, cy: number, r: number, colour: Col | ((x: number, y: number) => Col), alpha = 1) {
  ellipse(cx, cy, r, r, colour, alpha);
}
function rrectD(x: number, y: number, cx: number, cy: number, hw: number, hh: number, rad: number, deg = 0) {
  const [qx, qy] = deg ? rot(x, y, cx, cy, deg) : [x, y];
  const dx = Math.abs(qx - cx) - (hw - rad);
  const dy = Math.abs(qy - cy) - (hh - rad);
  const ax = Math.max(dx, 0);
  const ay = Math.max(dy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(dx, dy), 0) - rad;
}
function rrect(cx: number, cy: number, hw: number, hh: number, rad: number, colour: Col | ((x: number, y: number) => Col), alpha = 1, deg = 0) {
  const m = Math.hypot(hw, hh) + 3;
  fill([cx - m, cy - m, cx + m, cy + m], (x, y) => rrectD(x, y, cx, cy, hw, hh, rad, deg), colour, alpha);
}
function capsule(x1: number, y1: number, x2: number, y2: number, r: number, colour: Col | ((x: number, y: number) => Col), alpha = 1) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const len2 = vx * vx + vy * vy;
  fill(
    [Math.min(x1, x2) - r - 3, Math.min(y1, y2) - r - 3, Math.max(x1, x2) + r + 3, Math.max(y1, y2) + r + 3],
    (x, y) => {
      const t = clamp(((x - x1) * vx + (y - y1) * vy) / len2);
      return Math.hypot(x - (x1 + vx * t), y - (y1 + vy * t)) - r;
    },
    colour,
    alpha,
  );
}
// A curved stroke through points (quadratic-ish polyline of capsules).
function stroke(pts: [number, number][], r: number, colour: Col, alpha = 1) {
  for (let i = 0; i < pts.length - 1; i++) {
    capsule(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], r, colour, alpha);
  }
}
function arc(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, r: number, colour: Col, alpha = 1) {
  const pts: [number, number][] = [];
  const n = 28;
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  stroke(pts, r, colour, alpha);
}
// Deterministic speckles (flour dust, crumbs).
let seed = 20261214;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
function speckle(cx: number, cy: number, rx: number, ry: number, n: number, colour: Col, alpha: number, rMax = 4) {
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2;
    const d = Math.sqrt(rnd());
    circle(cx + Math.cos(a) * rx * d, cy + Math.sin(a) * ry * d, 1 + rnd() * rMax, colour, alpha * (0.35 + rnd() * 0.65));
  }
}

// ---------- palette ----------
const cream = C("#fff4dc");
const mint = C("#79cdbb");
const mintDark = C("#3f8f7d");
const tealFace = C("#173f3d");
const coral = C("#ef6f5c");
const amber = C("#ffc94d");
const white = C("#ffffff");
const flour = C("#fffaf0");

// ---------- warm kitchen backdrop ----------
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const t = y / H;
    let col = mix(C("#f9dcab"), C("#e99a63"), smooth(0, 0.85, t));
    // soft window glow from the upper left
    const glow = Math.exp(-(((x - 210) / 520) ** 2 + ((y - 190) / 460) ** 2));
    col = mix(col, C("#fff3cf"), glow * 0.55);
    // gentle vignette
    const v = Math.hypot(x - 512, y - 500) / 760;
    col = mix(col, C("#b8643c"), smooth(0.75, 1.25, v) * 0.35);
    const i = (y * W + x) * 3;
    px[i] = col[0];
    px[i + 1] = col[1];
    px[i + 2] = col[2];
  }
}
// arched window, upper left
rrect(196, 252, 128, 196, 96, C("#8a5a3b"), 0.9);
rrect(196, 252, 112, 180, 84, (x, y) => mix(C("#bfe6dd"), C("#fdf0bd"), clamp((y - 80) / 340)), 1);
capsule(196, 84, 196, 420, 7, C("#8a5a3b"), 0.85);
capsule(92, 252, 300, 252, 7, C("#8a5a3b"), 0.85);
circle(150, 168, 34, C("#fff7d6"), 0.9); // morning sun
ellipse(248, 150, 44, 17, white, 0.55);
ellipse(140, 330, 52, 18, white, 0.4);
// shelf with jars, upper right (kept soft and out of the joke's way)
rrect(836, 300, 150, 13, 6, C("#9a6238"), 0.95);
for (const [jx, jw, jh, jc] of [
  [742, 34, 62, "#d96f4e"],
  [806, 40, 84, "#7fb5a4"],
  [878, 32, 56, "#e9b44c"],
  [934, 38, 76, "#c95d63"],
] as const) {
  rrect(jx, 300 - jh, jw, jh, 14, C(jc), 0.92);
  rrect(jx, 300 - 2 * jh - 6, jw * 0.72, 9, 5, C("#7c4a2d"), 0.95);
  ellipse(jx - jw * 0.35, 300 - jh - jh * 0.3, 7, jh * 0.42, white, 0.28);
}
// hanging pan silhouettes, far right
capsule(958, 60, 958, 128, 6, C("#6e452a"), 0.8);
circle(958, 176, 48, C("#5d6d6a"), 0.85);
circle(958, 176, 36, C("#74857f"), 0.85);
// bunting string across the top — a little celebration for a first loaf
stroke([[330, 52], [512, 96], [700, 52]], 3, C("#a86a42"), 0.8);
for (let i = 0; i < 7; i++) {
  const t = i / 6;
  const bx = 352 + t * 330;
  const by = 58 + Math.sin(t * Math.PI) * 34;
  const cols = ["#ef6f5c", "#ffc94d", "#79cdbb", "#f49ac1"];
  fill([bx - 24, by - 4, bx + 24, by + 52], (x, y) => {
    const half = 20 * (1 - (y - by) / 46);
    return Math.max(Math.abs(x - bx) - half, by - y, y - (by + 46));
  }, C(cols[i % 4]), 0.95);
}

// ---------- counter ----------
fill([0, 836, W, H], (_x, y) => 838 - y, (x, y) => mix(C("#b97a45"), C("#8a5527"), clamp((y - 838) / 186)));
rrect(512, 846, 560, 16, 8, C("#cf9257"), 1);
for (const py of [902, 956]) capsule(0, py, W, py, 3, C("#7c4a24"), 0.55);
for (let i = 0; i < 26; i++) {
  const gx = rnd() * W;
  const gy = 866 + rnd() * 140;
  capsule(gx, gy, gx + 40 + rnd() * 90, gy + (rnd() - 0.5) * 6, 2, C("#9a6535"), 0.35);
}
// flour spill and a rolling pin resting after the battle
ellipse(512, 928, 330, 46, flour, 0.5);
ellipse(360, 916, 150, 30, flour, 0.55);
speckle(512, 922, 380, 52, 130, white, 0.8, 3.5);
capsule(96, 952, 300, 918, 21, C("#d9a05f"), 1);
capsule(96, 952, 300, 918, 21, C("#eebd83"), 0.35);
capsule(52, 962, 100, 951, 11, C("#a86a35"), 1);
capsule(298, 919, 348, 909, 11, C("#a86a35"), 1);
speckle(200, 934, 110, 16, 40, white, 0.85, 3);
// mixing bowl, lower right, with a spoon escaping
ellipse(864, 930, 104, 30, C("#38655e"), 1);
fill([752, 918, 976, 1010], (x, y) => Math.max(ellD(x, y, 864, 928, 108, 74), 922 - y), (x, y) =>
  mix(C("#4f8a7d"), C("#2e574f"), clamp((y - 922) / 80)),
);
ellipse(864, 926, 96, 24, C("#f3e3bd"), 1); // leftover dough
ellipse(836, 918, 40, 13, flour, 0.9);
capsule(918, 918, 982, 836, 9, C("#b9c4c2"), 1);
ellipse(990, 826, 17, 24, C("#cfdad7"), 1, 32);

// ---------- robot shadow + wobble ----------
ellipse(512, 934, 238, 34, C("#6e3f1e"), 0.38);
arc(512, 700, 300, 268, 196, 232, 6, white, 0.5);
arc(512, 700, 300, 268, 308, 344, 6, white, 0.5);
arc(512, 700, 344, 308, 202, 226, 5, white, 0.32);
arc(512, 700, 344, 308, 314, 338, 5, white, 0.32);

// ---------- legs & feet (one planted, one tiptoe of pure effort) ----------
capsule(462, 824, 452, 892, 27, mintDark, 1);
capsule(566, 818, 600, 862, 27, mintDark, 1);
ellipse(446, 906, 62, 25, coral, 1, -4);
ellipse(446, 894, 56, 20, C("#f98a72"), 1, -4);
ellipse(618, 876, 56, 23, coral, 1, 26); // lifted heel, toes down
ellipse(618, 865, 50, 18, C("#f98a72"), 1, 26);
speckle(446, 896, 52, 14, 26, white, 0.9, 3);

// ---------- arms hoisting (drawn before body and board) ----------
for (const s of [-1, 1]) {
  const shX = 512 + s * 128;
  const elX = 512 + s * 238;
  const haX = 512 + s * 252;
  capsule(shX, 700, elX, 586, 34, mintDark, 1);
  capsule(shX, 700, elX, 586, 34, mint, 0.55);
  capsule(elX, 586, haX, 452, 30, mintDark, 1);
  capsule(elX, 586, haX, 452, 30, mint, 0.55);
  circle(elX, 586, 38, C("#5aa893"), 1);
  circle(elX, 586, 38, mint, 0.4);
  circle(elX - 10, 574, 13, white, 0.35);
  // oven mitt gripping the board's underside
  ellipse(haX, 440, 46, 38, coral, 1, s * -14);
  ellipse(haX - s * 30, 462, 22, 17, coral, 1, s * 30);
  ellipse(haX - 12, 426, 26, 15, C("#f98a72"), 0.9, s * -14);
  speckle(haX, 440, 38, 28, 22, white, 0.85, 3);
}

// ---------- body with a flour-dusted apron ----------
ellipse(512, 724, 168, 128, (x, y) => mix(C("#8fd8c6"), C("#4d9c86"), clamp((y - 600) / 260)), 1);
ellipse(512, 724, 168, 128, mint, 0.25);
ellipse(452, 664, 62, 88, white, 0.28, 18); // belly light
// apron
fill([372, 640, 652, 856], (x, y) => {
  const widen = 94 + clamp((y - 652) / 190) * 40;
  return rrectD(x, y, 512, 748, widen, 100, 42);
}, (x, y) => mix(C("#fffaf0"), C("#f0dfc2"), clamp((y - 652) / 200)), 1);
capsule(438, 648, 512, 612, 13, C("#f6e7cb"), 1); // neck strap
capsule(586, 648, 512, 612, 13, C("#f6e7cb"), 1);
for (const s of [-1, 1]) {
  // a neat waist bow at each side, tied before the flour won
  ellipse(512 + s * 142, 730, 30, 16, coral, 1, s * -24);
  ellipse(512 + s * 142, 756, 28, 15, C("#d95a47"), 1, s * 24);
  circle(512 + s * 122, 743, 13, C("#c94f3d"), 1);
}
// apron pocket with a tiny wheat sprig stitched on
rrect(512, 796, 66, 40, 16, C("#f6e7cb"), 1);
rrect(512, 796, 66, 40, 16, C("#e8d3ac"), 0.35);
capsule(512, 828, 512, 772, 4.5, C("#c98d3d"), 1);
for (let i = 0; i < 4; i++) {
  ellipse(494, 818 - i * 14, 17, 7, C("#e9b44c"), 1, -40);
  ellipse(530, 818 - i * 14, 17, 7, C("#e9b44c"), 1, 40);
}
ellipse(512, 766, 8, 16, C("#e9b44c"), 1);
// flour handprint + dust all over the apron: the battle, documented
speckle(512, 752, 128, 104, 150, white, 0.95, 4.5);
ellipse(448, 716, 30, 36, white, 0.75, -12);
for (let i = 0; i < 4; i++) ellipse(424 + i * 16, 672 - (i % 2) * 7, 7, 15, white, 0.75, -14 + i * 8);
ellipse(586, 788, 42, 26, white, 0.6, 18);
ellipse(442, 830, 48, 16, white, 0.65, -6);

// ---------- head ----------
circle(338, 574, 34, mintDark, 1); // ear knobs
circle(686, 574, 34, mintDark, 1);
circle(338, 574, 19, amber, 1);
circle(686, 574, 19, amber, 1);
circle(332, 568, 6, white, 0.9);
circle(680, 568, 6, white, 0.9);
rrect(512, 548, 168, 138, 86, (x, y) => mix(C("#fff8e6"), C("#f2d9ae"), clamp((y - 416) / 270)), 1);
ellipse(430, 472, 76, 42, white, 0.55, -18); // dome shine
// a chef hat knocked cheerfully askew, flour and all
ellipse(402, 428, 58, 44, flour, 1, -16);
ellipse(452, 404, 62, 50, flour, 1, -8);
ellipse(506, 420, 48, 38, flour, 1, 6);
rrect(448, 452, 78, 24, 12, C("#f3e5c8"), 1, -9);
speckle(452, 420, 84, 40, 46, white, 0.9, 3.5);
// antenna with a wheat-gold bulb peeking past the hat
capsule(614, 438, 648, 386, 8, mintDark, 1);
circle(654, 376, 21, amber, 1);
circle(647, 369, 7, white, 0.95);
// face screen
rrect(512, 562, 132, 104, 62, (x, y) => mix(C("#1f514c"), tealFace, clamp((y - 462) / 200)), 1);
ellipse(448, 502, 62, 30, white, 0.13, -16);
// hopeful brows, raised as high as servos allow
arc(458, 522, 40, 26, 196, 332, 8, amber, 1);
arc(572, 518, 40, 26, 208, 344, 8, amber, 1);
// left eye: wide, glowing, hopeful
ellipse(458, 562, 27, 34, amber, 1);
ellipse(458, 568, 16, 21, C("#8a5410"), 1);
circle(449, 550, 9, white, 1);
circle(466, 578, 5, white, 0.85);
// right eye: squinting shut with pride (the wink of a champion)
arc(572, 566, 34, 26, 18, 168, 11, amber, 1);
// rosy cheeks
ellipse(416, 616, 30, 17, C("#f49a86"), 0.85, -8);
ellipse(612, 612, 30, 17, C("#f49a86"), 0.85, 8);
// small open smile, mid-triumphant-gasp
fill([466, 596, 560, 668], (x, y) => Math.max(ellD(x, y, 512, 612, 40, 34), 606 - y), C("#5c2e22"), 1);
fill([478, 622, 548, 664], (x, y) => Math.max(ellD(x, y, 512, 646, 30, 20), 628 - y), C("#ef7d72"), 1);
rrect(496, 611, 15, 8, 4, white, 0.95); // one proud tooth
// flour dusted across the face and dome
speckle(512, 500, 150, 84, 90, white, 0.9, 4);
ellipse(596, 478, 44, 24, white, 0.55, 14);
ellipse(404, 610, 34, 20, white, 0.5, -16);
speckle(512, 562, 126, 96, 42, white, 0.55, 3);

// ---------- flour cloud bursting around the board ----------
for (const [fx, fy, fr] of [
  [196, 430, 52], [262, 392, 64], [768, 386, 66], [838, 436, 50],
  [150, 486, 36], [884, 492, 38], [330, 352, 40], [700, 344, 42],
] as const) {
  circle(fx, fy, fr, flour, 0.34);
  circle(fx - fr * 0.3, fy - fr * 0.35, fr * 0.55, white, 0.38);
}
speckle(512, 410, 420, 110, 170, white, 0.85, 4);

// ---------- the board, tilted under its burden ----------
rrect(512, 432, 336, 27, 24, (x, y) => mix(C("#c98a4e"), C("#9a5f2c"), clamp((y - 404) / 56)), 1, 3.2);
rrect(512, 420, 336, 12, 10, C("#e0aa68"), 0.9, 3.2);
for (let i = 0; i < 7; i++) {
  const gx = 240 + i * 92;
  capsule(gx, 430 + (gx - 512) * 0.056, gx + 52, 433 + (gx - 512) * 0.056, 2.5, C("#8a5527"), 0.5);
}
speckle(512, 424, 320, 16, 90, white, 0.9, 3.5);

// ---------- THE LOAF: hilariously lopsided, sagging to the right ----------
const loafCol = (x: number, y: number): Col => {
  // tall golden dome on the left, drooping pale belly on the right
  const t = clamp((y - 150) / 280);
  let col = mix(C("#eaa94f"), C("#a55d22"), t);
  col = mix(col, C("#f6cf8a"), Math.exp(-(((x - 420) / 260) ** 2 + ((y - 218) / 130) ** 2)) * 0.65);
  col = mix(col, C("#7e4218"), smooth(352, 428, y) * 0.55);
  return col;
};
// main mass: union of a proud left dome and a slumping right shoulder
fill([168, 96, 872, 452], (x, y) => Math.min(
  ellD(x, y, 452, 296, 268, 148, -7),
  ellD(x, y, 648, 330, 196, 112, 9),
  ellD(x, y, 330, 322, 150, 108, -12),
), loafCol, 1);
// the droop: one end melting over the board's edge like it gave up
fill([700, 300, 900, 540], (x, y) => Math.min(
  ellD(x, y, 792, 402, 82, 104, 14),
  ellD(x, y, 822, 478, 48, 58, 8),
), loafCol, 1);
ellipse(838, 522, 30, 22, C("#c47a30"), 1, 10); // drip tip
// crust shading: darker rim low, warm bounce beneath
fill([168, 300, 872, 452], (x, y) => Math.max(
  Math.min(ellD(x, y, 452, 296, 268, 148, -7), ellD(x, y, 648, 330, 196, 112, 9)),
  372 - y,
), C("#8a4c1c"), 0.45);
ellipse(430, 214, 190, 74, C("#f8dc9e"), 0.5, -9); // sunlit crown
// flour dusting settled on top
ellipse(452, 196, 168, 46, flour, 0.75, -8);
ellipse(640, 252, 104, 34, flour, 0.6, 8);
speckle(500, 222, 250, 74, 150, white, 0.95, 4.5);
// the baker's scores: three slashes, the last one sliding off with the droop
for (const [sx, sy, deg, len] of [
  [356, 258, -32, 62],
  [478, 240, -28, 70],
  [602, 268, -16, 64],
  [716, 326, 18, 50],
] as const) {
  // a slash that opened in the oven: dark seam, pale crumb lip above it
  ellipse(sx, sy + 5, len, 10, C("#7e4218"), 0.9, deg);
  ellipse(sx, sy - 3, len * 0.94, 9, C("#fbe8bd"), 1, deg);
  ellipse(sx - len * 0.28, sy - 8, len * 0.42, 4.5, white, 0.85, deg);
}
// cracks and toasted freckles
speckle(512, 320, 290, 96, 120, C("#8a4c1c"), 0.5, 3.5);
stroke([[300, 356], [352, 372], [404, 366]], 4, C("#8a4c1c"), 0.55);
stroke([[560, 380], [616, 394], [668, 384]], 4, C("#8a4c1c"), 0.5);
// a tiny flag planted in the summit: LOAF ACHIEVED (drawn, no words needed)
capsule(430, 196, 430, 104, 5, C("#7c4a2d"), 1);
fill([430, 100, 526, 162], (x, y) => {
  const wave = Math.sin((x - 430) / 22) * 7;
  return Math.max(430 - x, x - 518, Math.abs(y - 128 - wave) - 24 * (1 - (x - 430) / 150));
}, coral, 1);
circle(462, 128, 11, white, 0.95);
circle(462, 128, 6, amber, 1);
// steam curls rising in a happy heart-ish swirl
for (const [sx, flip] of [[356, 1], [512, -1], [664, 1]] as const) {
  const pts: [number, number][] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    pts.push([sx + Math.sin(t * Math.PI * 2.1) * 26 * flip, 168 - t * 104]);
  }
  stroke(pts, 6, white, 0.38);
  stroke(pts, 3, white, 0.55);
}
// falling crumbs + celebration sparkles
for (let i = 0; i < 34; i++) {
  const cxp = 220 + rnd() * 600;
  const cyp = 452 + rnd() * 190;
  if (cxp > 372 && cxp < 652 && cyp < 700) continue; // keep the hopeful face crumb-free
  circle(cxp, cyp, 2.5 + rnd() * 4.5, C("#c47a30"), 0.9);
}
for (const [sx, sy, sr] of [[126, 540, 17], [906, 612, 19], [700, 108, 14], [338, 118, 13], [922, 560, 13], [108, 700, 14]] as const) {
  capsule(sx - sr, sy, sx + sr, sy, 4.5, amber, 0.95);
  capsule(sx, sy - sr, sx, sy + sr, 4.5, amber, 0.95);
  circle(sx, sy, 6, C("#ffe9a8"), 1);
}

// ---------- PNG encode (filterless rows + zlib) ----------
const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const raw = Buffer.alloc(H * (1 + W * 3));
for (let y = 0; y < H; y++) {
  raw[y * (1 + W * 3)] = 0;
  for (let x = 0; x < W; x++) {
    const si = (y * W + x) * 3;
    const di = y * (1 + W * 3) + 1 + x * 3;
    raw[di] = clamp(Math.round(px[si]), 0, 255);
    raw[di + 1] = clamp(Math.round(px[si + 1]), 0, 255);
    raw[di + 2] = clamp(Math.round(px[si + 2]), 0, 255);
  }
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // truecolour
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);
if (png.length > 1048576) throw new Error(`entry.png too large: ${png.length} bytes`);

const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? import.meta.dirname;
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "entry.png"), png);
console.log(`entry.png ${W}x${H} ${png.length} bytes -> ${join(outDir, "entry.png")}`);
