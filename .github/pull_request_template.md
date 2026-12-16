## What and why

<!-- One paragraph. Link the issue: `Closes #N` closes it on merge, `Part of #N` does not. -->

## Checklist

- [ ] `pnpm typecheck`, `pnpm lint`, `pnpm test` pass locally.
- [ ] Touched `emscripten/`? `pnpm format:native` was run (`pnpm lint:native` is clean).
- [ ] The body says `Closes #N`? Then `node scripts/board.mjs` was run and `docs/reference/BOARD.md` is committed in this PR: a PR that closes an issue regenerates the board.
- [ ] A perf baseline moved? The reason is written in `verification/perf-baselines/README.md`.

## Not verified

<!-- What this PR could not check headlessly (hardware GPU, live deploy, ...). -->
