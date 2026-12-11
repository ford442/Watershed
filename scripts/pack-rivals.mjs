#!/usr/bin/env node
/**
 * pack-rivals.mjs — bundle the racer pilot's ghosts (B.1).
 *
 *   node scripts/campaign.mjs --map all --vehicle all --pilot racer --hour 6 --out <dir> --ghosts
 *   node scripts/pack-rivals.mjs <dir>
 *
 * Deflates `<map>-<vehicle>-racer-h06-s0.wsghost` into public/rivals/<map>-<vehicle>.wsghost.z
 * (what src/systems/ghost/bundledRival.ts loads). Refuses a ghost that is not an unassisted,
 * finished, hour-6 run of the map its name says.
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'fflate';

const dir = process.argv[2];
if (!dir) { console.error('usage: node scripts/pack-rivals.mjs <campaign-out-dir>'); process.exit(2); }
const out = new URL('../public/rivals/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
let n = 0;
for (const f of readdirSync(dir).sort()) {
  const m = /^(.+)-(runner|raft)-racer-h06-s0\.wsghost$/.exec(f);
  if (!m) continue;
  const raw = readFileSync(join(dir, f));
  const ghost = JSON.parse(raw.toString('utf8'));
  if (ghost.mapId !== m[1] || ghost.launchHour !== 6 || ghost.assists || !(ghost.timeMs > 0)) throw new Error(`${f}: not a clean hour-6 run of ${m[1]}`);
  // The recorder keeps 3000 samples (5 min at 10 Hz): a longer run's ghost stops early, so it is no rival.
  if (ghost.timeMs >= 300_000) { console.warn(`${f}: skipped, ${(ghost.timeMs / 1000).toFixed(0)} s outlasts the 5 min ghost recorder`); continue; }
  const z = deflateSync(new Uint8Array(raw), { level: 9 });
  writeFileSync(join(out, `${m[1]}-${m[2]}.wsghost.z`), z);
  console.log(`${m[1]}-${m[2]}: ${raw.length} -> ${z.length} B, ${(ghost.timeMs / 1000).toFixed(1)} s`);
  n += 1;
}
if (!n) { console.error('no racer h06 ghosts found'); process.exit(1); }
