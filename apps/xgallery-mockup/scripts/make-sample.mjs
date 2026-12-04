#!/usr/bin/env node
// Generates placeholder art for the X Gallery mockup into public/sample/.
// Everything is synthetic SVG: gradient "photos", video frames and posters,
// and avatars. No real photos, no real video. Deterministic: rerunning the
// script produces identical files.
//
// Usage: node apps/xgallery-mockup/scripts/make-sample.mjs
// Counts and names must stay in step with src/sample/index.ts.

import { mkdirSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'public', 'sample');

export const PHOTO_COUNT = 26;
export const VIDEO_COUNT = 14;

const pad = (n) => String(n).padStart(2, '0');

// Small seeded PRNG (mulberry32) so output is stable.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hsl = (h, s, l) => `hsl(${Math.round(h) % 360} ${Math.round(s)}% ${Math.round(l)}%)`;

// Alternate portrait, square and landscape so grids look like a real library.
const SHAPES = [
  [1080, 1350],
  [1080, 1080],
  [1350, 1080],
  [1080, 1440],
];

function scene(seed, w, h) {
  const r = rng(seed);
  const hue = r() * 360;
  const hue2 = hue + 30 + r() * 90;
  const blobs = [];
  for (let i = 0; i < 5; i++) {
    const cx = Math.round(r() * w);
    const cy = Math.round(r() * h);
    const rad = Math.round((0.15 + r() * 0.35) * Math.min(w, h));
    const c = hsl(hue + r() * 120, 60 + r() * 30, 50 + r() * 25);
    blobs.push(`<circle cx="${cx}" cy="${cy}" r="${rad}" fill="${c}" opacity="${(0.35 + r() * 0.4).toFixed(2)}"/>`);
  }
  // Horizon band reads as a landscape at a glance.
  const hy = Math.round(h * (0.55 + r() * 0.25));
  const ground = hsl(hue2 + 40, 35, 18 + r() * 10);
  return {
    defs: `<linearGradient id="bg" x1="0" y1="0" x2="${r() > 0.5 ? 1 : 0}" y2="1">
      <stop offset="0" stop-color="${hsl(hue, 70, 62)}"/>
      <stop offset="1" stop-color="${hsl(hue2, 65, 30)}"/>
    </linearGradient>
    <filter id="soft"><feGaussianBlur stdDeviation="${Math.round(Math.min(w, h) / 18)}"/></filter>`,
    body: `<rect width="${w}" height="${h}" fill="url(#bg)"/>
  <g filter="url(#soft)">${blobs.join('')}</g>
  <path d="M0 ${hy} Q ${w * 0.3} ${hy - h * 0.08} ${w * 0.55} ${hy} T ${w} ${hy - h * 0.04} V ${h} H 0 Z" fill="${ground}" opacity="0.85"/>`,
  };
}

const svg = (w, h, defs, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>${defs}</defs>
  ${body}
</svg>
`;

function playBadge(w, h) {
  const s = Math.round(Math.min(w, h) * 0.16);
  const cx = w / 2;
  const cy = h / 2;
  return `<circle cx="${cx}" cy="${cy}" r="${s}" fill="#000" opacity="0.45"/>
  <path d="M ${cx - s * 0.35} ${cy - s * 0.5} L ${cx + s * 0.55} ${cy} L ${cx - s * 0.35} ${cy + s * 0.5} Z" fill="#fff"/>`;
}

function label(w, h, text) {
  const fs = Math.round(Math.min(w, h) * 0.04);
  return `<text x="${w - fs}" y="${h - fs}" text-anchor="end" font-family="system-ui, sans-serif" font-size="${fs}" fill="#fff" opacity="0.7">${text}</text>`;
}

function avatar(seed, initials) {
  const r = rng(seed);
  const hue = r() * 360;
  return svg(
    256,
    256,
    `<linearGradient id="a" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${hsl(hue, 75, 60)}"/>
      <stop offset="1" stop-color="${hsl(hue + 50, 70, 35)}"/>
    </linearGradient>`,
    `<rect width="256" height="256" fill="url(#a)"/>
  <text x="128" y="128" dy="0.35em" text-anchor="middle" font-family="system-ui, sans-serif" font-weight="700" font-size="104" fill="#fff">${initials}</text>`,
  );
}

function banner(seed) {
  const w = 1500;
  const h = 500;
  const s = scene(seed, w, h);
  return svg(w, h, s.defs, s.body);
}

function main() {
  mkdirSync(out, { recursive: true });
  for (const f of readdirSync(out)) if (f.endsWith('.svg')) unlinkSync(join(out, f));

  const files = [];
  const write = (name, content) => {
    writeFileSync(join(out, name), content);
    files.push(name);
  };

  for (let i = 1; i <= PHOTO_COUNT; i++) {
    const [w, h] = SHAPES[i % SHAPES.length];
    const s = scene(1000 + i, w, h);
    write(`p${pad(i)}.svg`, svg(w, h, s.defs, s.body + label(w, h, 'sample')));
  }

  for (let i = 1; i <= VIDEO_COUNT; i++) {
    // Videos are vertical (phone) or 16:9, alternating.
    const [w, h] = i % 2 ? [1080, 1920] : [1920, 1080];
    const s = scene(2000 + i, w, h);
    // "src" frame: what the fake player shows once "playing".
    write(`v${pad(i)}.svg`, svg(w, h, s.defs, s.body + label(w, h, 'sample video')));
    // Poster: same scene with a play badge.
    write(`v${pad(i)}-poster.svg`, svg(w, h, s.defs, s.body + playBadge(w, h)));
  }

  write('avatar-me.svg', avatar(7, 'AX'));
  write('banner-me.svg', banner(77));
  write('live-poster.svg', (() => {
    const [w, h] = [1080, 1920];
    const s = scene(3001, w, h);
    return svg(w, h, s.defs, s.body + label(w, h, 'sample live'));
  })());

  console.log(`make-sample: wrote ${files.length} files to ${out}`);
}

main();
