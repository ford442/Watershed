# Visual smoke baselines

Committed reference PNGs for `verification/visual_smoke.mjs` (CI job `visual-smoke`).

| File | Beat | Gate |
|------|------|------|
| `00_start_menu.png` | Start menu over the canyon (`?cleanTest=1&renderer=webgl&screenshot=1`) | **Required** |
| `01_spawn_topdown.png` | Glacier/spawn top-down (`no-pointer-lock`, segment −3) | Best-effort (skipped on F-8) |
| `02_waterfall_topdown.png` | Waterfall top-down (segment 14) | Best-effort |
| `03_slot_topdown.png` | Slot canyon top-down (segment 21) | Best-effort |
| `04_delta_open_water.png` | Delta open water (`?map=delta&vehicle=raft`, segment 6) | Best-effort |
| `05_delta_beach.png` | Delta beach landing (`?map=delta&vehicle=raft`, segment 21) | Best-effort |
| `10_touch_layout.png` | Touch controls at 390×844 (`?input=touch`) | Best-effort |
| `00_start_menu_ui200.png` / `10_touch_layout_ui200.png` | The start menu and the touch layout at 200 % UI scale (`?uiScale=2`, #558 B.3) | Best-effort |
| `11_glacial_hour06.png` / `12_glacial_hour14.png` | Glacial start segment at a 06:00 / 14:00 launch (the sun moves) | Best-effort |
| `13_meander_hour06.png` / `14_meander_hour14.png` | Meander segment 2 at a 06:00 / 14:00 launch | Best-effort |

**The default set is TSL (#609).** The unsuffixed PNGs are the default boot: node materials on
`WebGPURenderer`'s WebGL2 backend (every shot forces `renderer=webgl`, and `auto` keeps a capture run on
WebGL2 anyway). They are the former `__material-tsl` twins, renamed when the default flipped — the frames
are the same code path (`?material=tsl` then, the default now).

**`__material-glsl` twins** (#609): every row above also has a `<label>__material-glsl.png`, the former
unsuffixed GLSL set, captured with `?material=glsl` (`pnpm test:visual-smoke:glsl`, the `visual-smoke-glsl`
CI job) for as long as the one-release escape hatch exists. Delete them with it. The ones over threshold
(01–05, 10 and its ui200 twin, 11, 14) were re-captured on #609's branch. They dated from #530, and a
build of main drew the same frames, so they were stale there too (`01_spawn_topdown`: main's own output
and this branch's `?material=glsl` output differ on 0.00 % of pixels).

History of the node set (#555 A.1): the node boot is slower on SwiftShader, so its top-down teleports
soft-skip more often than the GLSL ones; each baseline was captured from a run where the teleport landed
(13/14 only with `VISUAL_TELEPORT_TIMEOUT_MS=120000 VISUAL_SCREENSHOT_TIMEOUT_MS=120000`: the first frame
after the meander teleport takes longer than CI's 15 s screenshot limit, so CI soft-skips them). On
#594 B.2's build `01_spawn_topdown` and `13_meander_hour06` differed between the backends on 0.07 % of
pixels, and the GLSL set (now `__material-glsl`) was the stale one.

**Gate** (#518 C): a best-effort shot over threshold is informational. The run fails on the
required shot (structural or over threshold), on any shot that captured with **no baseline here**
(a new shot lands with its PNG), on a native module fetched twice, and on hard page errors on a
required shot.

Top-down baselines were seeded from historical `verification/webgl/*` captures. Refresh them on a host that can complete a healthy post-start SwiftShader boot (or a real GPU).

## Refresh (one command)

```bash
pnpm build
pnpm preview --host 127.0.0.1 --port 4173 &
UPDATE_BASELINES=1 WATERSHED_URL=http://127.0.0.1:4173 pnpm test:visual-smoke:update
```

The GLSL escape-hatch set, one or more labels at a time (`VISUAL_ONLY` takes a comma list):

```bash
UPDATE_BASELINES=1 WATERSHED_URL=http://127.0.0.1:4173 VISUAL_ONLY=01_spawn_topdown pnpm test:visual-smoke:glsl:update
```

Or against the dev server:

```bash
WATERSHED_URL=http://127.0.0.1:3000 pnpm test:visual-smoke:update
```

Commit updated PNGs only when the visual change is intentional.

## SwiftShader note

- Do **not** replace these with first-person post-start captures (sky-only / F-1).
- If topdown boots fail with Maximum update depth (F-8), the harness **skips** those shots instead of treating blank/sky frames as regressions.

## Baseline changes (#518 C, 2026-10-27)

- `01_spawn_topdown.png` — the old file was a capture of the **start menu**, not an in-run frame,
  so every healthy boot "failed" it by ~17.6%. Replaced with the glacial spawn top-down; CI's
  capture of the same shot on `main` (run 39768991687) matches it within 0.15%.
- `14_meander_hour14.png` — the 71% diff was not the moving sun (#515). The old file caught the
  runner back at the start (HUD 0.01 km, first-person framing) because the segment-2 teleport
  had not landed. Replaced with the landed top-down, framed like `13_meander_hour06` (0.10 km).
  Its HUD now reads CANYON SUMMER: before #518 B the treadmill biome debounce only committed
  in a frame gap over 400 ms, so segment 2 still said GLACIER.
- `04_delta_open_water.png`, `05_delta_beach.png` — new (they were missing, which the harness
  now fails on). Both are fog/bloom-heavy under SwiftShader; treat them as smoke, not art.
- Kept: `13_meander_hour06.png` (a landed capture matches it within ~1%; the HUD label is the
  difference). `03_slot_topdown.png` is also a start-menu capture, but today's segment-21 shot
  lands on the WIPEOUT overlay on CI and locally alike, so there is no good frame to baseline
  yet; it stays informational until the teleport is fixed.
- Known flake: the meander top-down teleport lands in roughly one run of two or three locally;
  a capture that misses it diffs ~44% and shows up under "Best-effort over threshold".
