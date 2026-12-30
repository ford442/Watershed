/**
 * race_players.mjs — the two players of a race (#671), for race_smoke.mjs and the race HUD's screen
 * in a11y_audit.mjs: a headless Chromium process each, with GL draw calls stubbed out (a software
 * rasterizer draws a frame or two a second, and the run clock would play in slow motion; nothing
 * the sim reads comes back from the GPU).
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer';

/** The friend's body while the line is up (src/race/RaceStage.tsx), as three writes it. */
const FRIEND_COLOR = 'ff9ecb';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function chromePath() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
  return ['/opt/pw-browsers/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(
    (file) => fs.existsSync(file) && fs.statSync(file).isFile(),
  );
}

export async function until(what, ask, ms = 30_000) {
  let last = null;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const answer = await ask().catch((error) => void (last = error));
    if (answer) return answer;
  }
  throw new Error(`timed out waiting for: ${what}${last ? ` (${last.message})` : ''}`);
}

/** One player: a browser of its own and the page it plays in. */
export async function openPlayer(name, savedRivers, outDir) {
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: chromePath(),
    protocolTimeout: 120_000,
    args: [
      '--no-sandbox', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--disable-dev-shm-usage',
      // Loopback addresses as they are: a CI box answers no multicast DNS for the names that would hide them.
      '--disable-features=WebRtcHideLocalIpsWithMdns',
    ],
  });
  const errors = [];
  const newPage = async () => {
    const page = await browser.newPage();
    await page.setViewport({ width: 960, height: 600 });
    page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`));
    await page.evaluateOnNewDocument((saved) => {
      for (const call of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced', 'drawRangeElements']) {
        WebGL2RenderingContext.prototype[call] = () => {};
      }
      // three announces its scenes to its devtools: that is where the friend's boat is looked for.
      window.scenes = [];
      window.__THREE_DEVTOOLS__ = new EventTarget();
      window.__THREE_DEVTOOLS__.addEventListener('observe', ({ detail }) => detail.isScene && window.scenes.push(detail));
      // SAVE RUN RECORD hands the browser a file; keep what is in it.
      const createObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => {
        if (blob instanceof Blob && blob.type === 'application/json') void blob.text().then((text) => (window.savedFile = text));
        return createObjectURL(blob);
      };
      if (saved && !localStorage.getItem('race-smoke')) {
        localStorage.setItem('race-smoke', '1');
        localStorage.setItem('watershed.userLevels', saved);
      }
    }, savedRivers && JSON.stringify(savedRivers));
    return page;
  };
  const page = await newPage();
  const press = (text, scope = 'body') =>
    page.evaluate(
      ([s, t]) => {
        const button = [...document.querySelectorAll(`${s} button`)].find((b) => b.innerText.replace(/^✓\s*/, '').trim() === t);
        if (!button || button.disabled) return false;
        button.click();
        return true;
      },
      [scope, text],
    );
  return {
    name,
    browser,
    page,
    errors,
    newPage,
    press,
    pressed: (text, scope) => until(`${name}: the button "${text}"`, () => press(text, scope), 60_000),
    /** The value of the element with this test id's data attribute. */
    data: (id, key) => page.evaluate(([i, k]) => document.querySelector(`[data-testid="${i}"]`)?.dataset[k] ?? null, [id, key]),
    text: (id) => page.evaluate((i) => document.querySelector(`[data-testid="${i}"]`)?.textContent ?? '', id),
    lobby: () => page.evaluate(() => document.querySelector('.race-lobby')?.dataset.phase ?? null),
    link: (label) => until(`${name}: the ${label.toLowerCase()}`, () => page.evaluate((l) => document.querySelector(`input[aria-label="${l}"]`)?.value, label)),
    /** Where this page draws the friend's boat ([x, y, z]), or null while it draws none. */
    friendsBoat: () =>
      page.evaluate((color) => {
        let at = null;
        for (const scene of window.scenes) {
          scene.traverse((it) => {
            if (it.isMesh && it.material?.color?.getHexString?.() === color && it.parent.visible) at = it.parent.position.toArray();
          });
        }
        return at;
      }, FRIEND_COLOR),
    distance: () => page.evaluate(() => Number.parseFloat(document.querySelector('.hud-readout__distance')?.innerText ?? '0')),
    shot: (file) => page.screenshot({ path: path.join(outDir, `${file}-${name}.png`) }),
  };
}
