# History, profile, challenge, rivals, photo mode

Everything here works with no server (the league stays out, #456). Each piece is local data, a file, or a `#fragment` link.

## Run history (`systems/history/`)
- `STORE_KEYS.history` (`watershed.history`), `HISTORY_VERSION = 1`: the last `HISTORY_MAX_PER_MAP` (40) runs per map, `HISTORY_MAX_MAPS` (24) maps. A file from a *newer* version is never overwritten (`{ok:false, reason:'newer'}`); bad entries are dropped on read.
- Entries are written by `historyTally` (a lazy chunk behind `historyBoot`): finishes from `runFinish`, a death-ended run once the next `runId` is seen, deaths by segment, hazard counts. Only runs that earn stones are kept (`runEarnsStones`).
- Aggregates (`runHistory.ts`, pure): `timeTrend`, `deathsBySegment`, `segmentDurations`, `bestByHour` (unassisted finishes only).
- Screen: Start menu → HISTORY (`ui/HistoryPanel.tsx`, lazy; i18n part `history`). Trend chart (role=img + text), a heat strip whose cells carry counts, a per-launch-hour table.

## `.wsprofile` (Options → General → Saved data)
`systems/profile/`: a deflated JSON envelope (`fflate`, v1) of settings, personal bests, history, user rivers. `readProfile` validates each section and lists `problems`; `planProfileImport(local, incoming, 'merge' | 'replace')` says what would change; `applyProfile(..., confirmed)` throws `ProfileNotConfirmedError` unless `confirmed === true`. Merge keeps the faster PB whole and never touches settings; erosion is never exported.

## `.wschallenge` / `#challenge=`
`systems/challenge/challengeShare.ts`: river (the `riverShare` v2 codec, validated with the level validator), launch hour, weather, vehicle and an attached ghost, in one base64url(deflate(json)) fragment (`payloadCodec.ts`). Over `CHALLENGE_LINK_MAX_CHARS` the results screen saves a `.wschallenge` file instead. `parseChallenge` enforces the fairness keys: the ghost must be unassisted, on the same map, hour, conditions and vehicle, and hash-verified (`ChallengeError` codes `ghost-*`). The Start menu's card (`components/ChallengeCard.tsx`) shows it and races it: the ghost becomes the rival (`setRivalGhost`). Works offline (`test:offline-smoke` opens a `#challenge=` link with the server stopped).

## Bundled racer rivals
See `BALANCE.md` → *Bundled racer rivals*. `public/rivals/<map>-<vehicle>.wsghost.z`, precached, shown (amber) when there is neither a PB ghost nor a rival of your own; `raceFairness.judgeStoredRival` withholds it at another hour / conditions / with assists. The delta raft (518 s) outlasts the 5-minute ghost recorder, so it has none.

## Restart
RESTART disposes the browser `RunContext` instead of reloading (`RUN_CONTEXT.md` → *Restart*).

## Photo mode (Pause → PHOTO)
- `ui/PhotoPanel.tsx` (lazy; i18n part `photo`): the drawer and the pointer surface. `components/PhotoStage.tsx` (lazy, mounted while open): the free camera and capture.
- The sim never resumes: the phase stays `paused`; the camera is lent to the default camera for the render only (`director/cameraSwap.ts`, restored bit for bit), so the runner's camera, the sim clock and replays are untouched. The HUD is not rendered while it is open.
- Camera: W A S D / arrows (in-drawer arrows walk the controls), Q E / Space C, Shift or RB to hurry; drag or right stick to look; wheel / pinch to dolly; left stick + LT / RT on a pad; six on-screen buttons for touch. Bounded to the canyon: `photoBounds.ts` clamps to ±24 m of the nearest live centreline sample and to a band over the water up to past the rim, segment-relative (never an absolute world Y).
- Look: FOV 30–110°, exposure ±3 EV (a linear gain before the output transform), depth of field (a 14-tap disc blur driven by depth, in `nodePostPipeline.ts`; inert at its defaults), time-of-day scrub (`photoSky.ts` re-seeds the sky clock and puts launch hour, atmosphere and elapsed time back on exit).
- Capture: PNG ×1 / ×2 from `canvas.toBlob` in the frame the post chain drew (×2 raises the Canvas dpr for three frames, capped at 8192 px, then restores it). Pad: d-pad walks and steps the drawer, A presses, Y saves ×1, X hides the drawer, B leaves; keyboard: Esc leaves, H hides the drawer.
