#!/usr/bin/env node
/**
 * race_smoke.mjs — a live race between two browsers (#671).
 *
 *   pnpm build && pnpm test:race-smoke
 *
 * Two headless Chromium processes (two, so neither page is a background tab of the other), one
 * `vite preview` of build/, and nothing else: the invite and the answer are carried by this script,
 * as the players would, and the WebRTC connection between the pages is a loopback one.
 *
 *   1. the host picks a river of its own and makes an invite; the guest opens it, joins, and its
 *      answer is opened in a second tab of the host's browser, which hands it to the first;
 *   2. the guest is sent the river; axe-core over each screen of the lobby;
 *   3. both READY; each page plays its own run in real time with the forward key held, the guest
 *      braking first so there is a gap; the gap readout is sampled in both pages on the way;
 *   4. both finish. Each page's `.wsrun`, saved with its own button, is re-simulated headless
 *      (`pnpm campaign --verify`, alongside the rematch) and has to be verified: the friend's boat
 *      was never in it;
 *   5. each page drew the friend's boat to where the friend's record ends, and what the readouts
 *      said is the difference of the two records: at every split, and at the finish to the
 *      millisecond;
 *   6. a rematch on the same line; the guest's browser is killed early in it, and the host is
 *      told, keeps the boat as a ghost, and its own run goes on (further, or all the way).
 *
 * The players are race_players.mjs: a browser each, with the GL draw calls stubbed out (the run
 * clock takes at most five steps a frame, and a software rasterizer draws too few of them).
 * Writes verification/output/race-smoke/ (both records, screenshots).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AxePuppeteer } from '@axe-core/puppeteer';
import { preview } from 'vite';
import { openPlayer, sleep, until } from './race_players.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'verification/output/race-smoke');
const RIVER_FILE = path.join(ROOT, 'verification/fixtures/league/straight_run.json');
const PAGE_PORT = Number(process.env.RACE_SMOKE_PORT ?? 4183);
const PAGE = `http://127.0.0.1:${PAGE_PORT}`;
const QUERY = '?renderer=webgl&quality=medium&vehicle=runner';
const RUN_MS = Number(process.env.RACE_SMOKE_RUN_SECONDS ?? 240) * 1000;
/** The guest brakes for this long after GO, then goes. */
const GUEST_LATE_MS = 6_000;
/** How far into the rematch the guest's browser is killed: early, the line takes ~20 s to be declared lost. */
const KILL_AFTER_MS = 2_000;
/** A record's splits are on the ghost clock's 10 Hz; the race's are to the step. */
const SPLIT_GRAIN_MS = 100;

const river = JSON.parse(fs.readFileSync(RIVER_FILE, 'utf8'));
const t0 = Date.now();
const pass = (step, detail = '') => console.log(`  ✓ ${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s ${step}${detail ? `  (${detail})` : ''}`);
const check = (ok, step, detail = '') => {
  if (!ok) throw new Error(`${step}${detail ? `: ${detail}` : ''}`);
  pass(step, detail);
};

async function openMenu(player, hash = '') {
  await player.page.goto(`${PAGE}/${QUERY}${hash}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
}

const menuIsReady = (player) =>
  until(`${player.name}: the start menu`, () => player.page.evaluate(() => document.querySelector('.start-menu-start-btn')?.disabled === false), 90_000);

async function audit(player, screen) {
  const axe = await new AxePuppeteer(player.page).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).include('.race-lobby').analyze();
  const bad = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  check(bad.length === 0, `axe over the lobby, ${screen}`, bad.map((v) => `${v.id}: ${v.nodes[0]?.html}`).join(', ') || `${axe.passes.length} rules pass`);
}

/** Both press READY (it waits for the engine: a guest comes in past the menu); resolves once each page's start is set. */
async function readyUp(players, race) {
  for (const player of players) await player.pressed('READY', '.race-lobby');
  await Promise.all(players.map((p) => until(`${p.name}: the start of race ${race}`, async () => (await p.data('race-hud', 'phase')) === 'racing', 90_000)));
}

/** The gap readout at each split, as this page showed it. */
function watchGap(player) {
  const seen = new Map();
  let on = true;
  const done = (async () => {
    for (; on; await sleep(120)) {
      const gap = await player.page.evaluate(() => ({ ...document.querySelector('[data-testid="race-gap"]')?.dataset })).catch(() => ({}));
      if (gap.kind === 'split') seen.set(Number(gap.segment), Number(gap.gapMs));
    }
  })();
  return async () => {
    on = false;
    await done;
    return seen;
  };
}

/**
 * Holds forward (after `brakeMs` of braking) and, when the run has stopped getting anywhere (a rock,
 * a bank), jumps and steps to one side, then the other. Resolves to a stop.
 */
function pilot(player, brakeMs = 0) {
  const { keyboard } = player.page;
  let on = true;
  const done = (async () => {
    if (brakeMs > 0) {
      await keyboard.down('KeyS');
      await sleep(brakeMs);
      await keyboard.up('KeyS');
    }
    await keyboard.down('KeyW');
    let best = 0;
    let since = Date.now();
    for (let side = 0; on; await sleep(250)) {
      const km = await player.distance();
      if (km > best) {
        best = km;
        since = Date.now();
      } else if (Date.now() - since > 2_000) {
        const key = side++ % 2 === 0 ? 'KeyA' : 'KeyD';
        await keyboard.down(key);
        await keyboard.press('Space', { delay: 100 });
        await sleep(900);
        await keyboard.up(key);
      }
    }
    await keyboard.up('KeyW');
  })().catch(() => {});
  return () => {
    on = false;
    return done;
  };
}

async function record(player) {
  await player.pressed('SAVE RUN RECORD', '.race-results');
  const text = await until(`${player.name}: the saved record`, () => player.page.evaluate(() => window.savedFile));
  const file = path.join(OUT_DIR, `${player.name}.wsrun`);
  fs.writeFileSync(file, text);
  return { file, run: JSON.parse(text) };
}

/** `pnpm campaign --verify`, as anyone with the file would run it. */
const verify = (file) =>
  new Promise((resolve) => {
    // Without the NODE_ENV=production `vite preview` left in this process: the harness loads its modules for Node.
    const { NODE_ENV: _, ...env } = process.env;
    const child = spawn(process.execPath, ['scripts/campaign.mjs', '--verify', file, '--river', RIVER_FILE], { cwd: ROOT, env });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.once('exit', (code) => resolve({ ok: code === 0, out }));
  });

async function main() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const players = [];
  let web = null;
  try {
    web = await preview({ root: ROOT, preview: { port: PAGE_PORT, strictPort: true, host: '127.0.0.1' }, logLevel: 'error' });
    const [host, guest] = await Promise.all([
      openPlayer('host', [{ id: 'straight-run', savedAt: 1, level: river }], OUT_DIR),
      openPlayer('guest', null, OUT_DIR),
    ]);
    players.push(host, guest);

    // --- the invite ---
    await openMenu(host);
    await menuIsReady(host);
    await host.pressed('RACE A FRIEND');
    await until('the river', () => host.page.evaluate((name) => {
      const option = [...document.querySelectorAll('.race-lobby [role="radio"]')].find((b) => b.innerText.toLowerCase() === name.toLowerCase());
      option?.click();
      return option?.getAttribute('aria-checked') === 'true';
    }, river.metadata.name));
    await audit(host, 'empty');
    await host.shot('1-empty');
    await host.pressed('MAKE AN INVITE');
    const invite = await host.link('Invite link');
    await audit(host, 'with an invite');
    await host.shot('2-invite');
    pass('the host has an invite', `${invite.length} characters`);

    await openMenu(guest, new URL(invite).hash);
    await guest.pressed('JOIN THE RACE');
    const answer = await guest.link('Answer link');
    pass('the guest has an answer', `${answer.length} characters`);

    const tab = await host.newPage();
    await tab.goto(`${PAGE}/${QUERY}${new URL(answer).hash}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await until('the hand-over', () => tab.evaluate(() => document.body.innerText.includes('has this answer now')), 90_000);
    await tab.close();
    await host.page.bringToFront();
    await Promise.all(players.map((p) => until(`${p.name}: the lobby`, async () => (await p.lobby()) === 'lobby')));
    pass('connected: the answer opened in another tab found its room');
    await until('the river at the guest', async () => (await guest.text('race-river')).includes(river.metadata.name));
    pass('the guest has the host’s river', await guest.text('race-river'));
    await audit(guest, 'together');
    await guest.shot('3-lobby');

    // --- the race ---
    await readyUp(players, 1);
    pass('both worlds are up: the countdown runs');
    await until('GO', async () => !/^[1-9]/.test(await guest.text('race-countdown')), 15_000);
    const watches = players.map(watchGap);
    const pilots = [pilot(host), pilot(guest, GUEST_LATE_MS)];
    await sleep(10_000);
    await Promise.all(players.map((p) => p.shot('4-race')));
    await Promise.all(players.map((p) => until(`${p.name}: the finish`, async () => (await p.data('race-results', 'gapMs')) || null, RUN_MS)));
    const [hostSaw, guestSaw] = await Promise.all(watches.map((stop) => stop()));
    await Promise.all(pilots.map((stop) => stop()));
    await Promise.all(players.map((p) => p.shot('5-results')));
    pass('both finished', `host: ${await host.page.evaluate(() => document.querySelector('.race-results-line').innerText)}; guest: ${await guest.page.evaluate(() => document.querySelector('.race-results-line').innerText)}`);

    const runs = [await record(host), await record(guest)];
    // Read at the end: the rematch need not wait for them.
    const verdicts = Promise.all(runs.map((it) => verify(it.file)));

    // --- the readouts against the records ---
    const [a, b] = runs.map((it) => it.run.claim);
    const gap = a.timeMs - b.timeMs;
    check(Math.abs(gap) >= 100, 'the two runs are apart', `${gap} ms`);
    for (const [player, want] of [[host, gap], [guest, -gap]]) {
      const shown = Number(await player.data('race-results', 'gapMs'));
      check(Math.abs(shown - want) < 0.5, `the ${player.name}'s result is the difference of the records`, `${shown} ms`);
    }
    for (const [player, other] of [[host, b], [guest, a]]) {
      // Its last sample is up to three steps before the record's last.
      const boat = await player.friendsBoat();
      const off = boat ? Math.hypot(...boat.map((v, i) => v - other.pose[i])) : Infinity;
      check(off < 2, `the friend's boat, as the ${player.name} sees it, is where the friend's record ends`, `${off.toFixed(2)} m off`);
    }
    // A record's splits start again at a respawn; the race's do not.
    check(runs.every((it) => it.run.respawns.length === 0), 'neither run respawned');
    const theirs = new Map(b.splits.map((s) => [s.segmentIndex, s.tMs]));
    const splits = new Map(a.splits.filter((s) => theirs.has(s.segmentIndex)).map((s) => [s.segmentIndex, s.tMs - theirs.get(s.segmentIndex)]));
    // The one ahead sees fewer: its HUD is gone once it has finished.
    for (const [player, saw, sign, least] of [[host, hostSaw, 1, 2], [guest, guestSaw, -1, 3]]) {
      const read = [...saw].filter(([segment]) => splits.has(segment));
      check(read.length >= least, `the ${player.name} was shown the gap at splits on the way`, `${read.length} of ${splits.size}`);
      const off = read.map(([segment, ms]) => ({ segment, ms, want: sign * splits.get(segment) })).filter((it) => Math.abs(it.ms - it.want) > 2 * SPLIT_GRAIN_MS);
      check(off.length === 0, `the ${player.name}'s gap readout matches the split difference`, off.map((it) => `segment ${it.segment}: ${it.ms} ms, not ${it.want}`).join('; ') || read.map(([s, ms]) => `${s}: ${Math.round(ms)}`).join(', '));
    }

    // --- the rematch, and a friend who vanishes ---
    for (const player of players) await player.pressed('REMATCH');
    await Promise.all(players.map((p) => until(`${p.name}: the lobby again`, async () => (await p.lobby()) === 'lobby')));
    await audit(host, 'before a rematch');
    await readyUp(players, 2);
    pass('a rematch on the same line');
    const last = players.map((player) => pilot(player));
    await until('GO of race 2', async () => !/^[1-9]/.test(await host.text('race-countdown')), 15_000);
    await sleep(KILL_AFTER_MS);
    guest.browser.process().kill('SIGKILL');
    // A dead line is noticed after some 20 s of silence, and the river may end first: the HUD (its
    // status line and distance) goes with the run, and the results say the line was lost instead.
    const toldLost = async () =>
      (await host.text('race-status')).startsWith('Connection lost') || (await host.text('race-results')).includes('connection to your friend was lost');
    await until('the lost line', toldLost, 45_000);
    await host.shot('6-lost');
    pass('the guest is gone: the host is told');
    // A finished river is the run going on after the friend was gone, as much as a distance that grows.
    const finished = () => host.data('race-results', 'gapMs').then((gap) => gap !== null);
    const before = await host.distance();
    const went = await until('the host’s run going on', async () => {
      if (await finished()) return 'to the finish';
      const km = await host.distance();
      return km > before + 0.01 && `${before} → ${km} km`;
    });
    check((await finished()) || (await host.data('race-hud', 'phase')) === 'racing', 'the host’s run goes on', went);
    await last[0]();
    (await verdicts).forEach(({ ok, out }, i) => check(ok, `the ${players[i].name}'s .wsrun verifies headless`, ok ? out.match(/^run .*$/m)?.[0] : `\n${out}`));
    check(players.every((p) => p.errors.length === 0), 'no page errors', players.flatMap((p) => p.errors).slice(0, 3).join(' | '));
    console.log('\nrace smoke passed.');
  } catch (error) {
    await Promise.all(players.map((p) => p.shot('failed').catch(() => {})));
    console.error(`  ✗ ${error.message}`);
    for (const line of players.flatMap((p) => p.errors).slice(0, 5)) console.error(`    ${line}`);
    process.exitCode = 1;
  } finally {
    await Promise.all(players.map((p) => p.browser.close().catch(() => {})));
    await web?.close();
  }
}

await main();
process.exit();
