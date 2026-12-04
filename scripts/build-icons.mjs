#!/usr/bin/env node
/**
 * build-icons.mjs — rasterize assets/icons/icon.svg into the web app manifest's icons
 * (#597 E.2): public/icons/icon-{192,512}.png (rounded, purpose "any"),
 * icon-maskable-512.png (full bleed: the art is a scene, so a platform crop loses only
 * rock and sky — the river and the canyon notch sit in the centre 80 % safe zone; purpose
 * "maskable") and apple-touch-icon.png (180 px, iOS). The PNGs are committed; run this
 * after changing the SVG. Puppeteer drives any local Chrome (CHROME_PATH, then the usual paths).
 *
 *   pnpm build:icons
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SVG = fs.readFileSync(path.join(ROOT, 'assets/icons/icon.svg'), 'utf8');
const OUT = path.join(ROOT, 'public/icons');

/** name → [size, how the art sits in it] */
const ICONS = [
  ['icon-192.png', 192, 'rounded'],
  ['icon-512.png', 512, 'rounded'],
  ['icon-maskable-512.png', 512, 'maskable'],
  ['apple-touch-icon.png', 180, 'square'],
];

function page(size, mode) {
  const art = SVG.replace(/<\?xml[^>]*>/, '');
  const radius = mode === 'rounded' ? size * 0.1875 : 0;
  return `<!doctype html><html><body style="margin:0;background:transparent">
    <div style="width:${size}px;height:${size}px;position:relative;overflow:hidden">
      <div style="position:absolute;inset:0;border-radius:${radius}px;overflow:hidden">
        ${art.replace('<svg ', '<svg width="100%" height="100%" ')}
      </div>
    </div></body></html>`;
}

function chromePath() {
  for (const c of [process.env.CHROME_PATH, '/opt/pw-browsers/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium']) {
    if (c && fs.existsSync(c)) return c;
  }
  return undefined;
}

const puppeteer = (await import('puppeteer')).default;
const browser = await puppeteer.launch({ headless: true, executablePath: chromePath(), args: ['--no-sandbox'] });
try {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [name, size, mode] of ICONS) {
    const p = await browser.newPage();
    await p.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
    await p.setContent(page(size, mode));
    await p.screenshot({ path: path.join(OUT, name), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    await p.close();
    console.log(`public/icons/${name}  ${size}×${size}  ${mode}`);
  }
} finally {
  await browser.close();
}
