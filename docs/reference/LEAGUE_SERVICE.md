# Ghost League — the verification service (#660 B, D)

`server/` is a small Node service that takes a finished run's `.wsrun`
([`RUN_RECORD.md`](./RUN_RECORD.md)), re-simulates it with this repository's own headless sim, and puts
the time **the re-simulation reached** on a board. What a client claims is compared, never used. It is
deployed apart from the static site, and the site works without it: `VITE_LEAGUE_URL` decides at build
time whether the game has a league at all.

What it sends and keeps about players: [`LEAGUE_PRIVACY.md`](./LEAGUE_PRIVACY.md).

```bash
pnpm league:build        # this checkout's verifier bundle → server/builds/<key>/
pnpm league:start        # the service, from the environment (below)
pnpm test:league         # the service against a real Postgres (LEAGUE_TEST_DATABASE_URL)
pnpm test:league-smoke   # a league run in a browser, end to end (needs a build made with VITE_LEAGUE_URL=http://127.0.0.1:8787)
```

## How a run is judged

1. **Intake** (`server/src/http/intake.ts`), cheapest check first: the shape (Ajv, precompiled from
   `src/formats/run.schema.json`), the clock, duplicates, the device's allowance, the queue's length.
   Accepted runs are stored and queued in Postgres; the reply is 202 with an id to ask about.
2. **Verification** (`server/src/verify/`): each run gets a `worker_threads` thread of its own, on the bundle
   of a build, with a CPU allowance of 5 s per simulated second (at least 15 s) and a 512 MB heap.
   The thread is stopped past it. CPU time, not wall time, so a busy machine delays an honest run and
   does not fail it.
3. **Placing**: the finish, splits and ghost come from the re-simulation. A device holds one place per
   board, its best.

The bundle is `src/sim/headless/` built as it is, with the page's WASM pair and the deterministic Rapier.
The HTTP process never loads sim code (`scripts/check-dependency-direction.mjs` holds `server/` to
headless and `runRecord/` modules).

### Boards

| Board | Key | Closes to new runs |
|-------|-----|--------------------|
| Today's River | `daily_2026-12-28_runner_a0_h07` | 48 h after its UTC day ends |
| A Workshop river, by content hash | `river_1a2b3c4d_2026-W53_runner_a0_h18` | when its ISO week ends (UTC) |

Vehicle, assists (hex bits) and launch hour are part of the key, as they already are for local bests.
A river gets a board only after the service's own novice has finished it, the same check as the
Workshop's green Verify. The answer is kept per river. Authored maps outside the daily have no board.

## Seasons: a board is never re-ranked

A build is keyed by the hash of its bundle, so any change to sim **code** is a new build even when the
tuning tables' fingerprint is unchanged. At start, before it verifies anything for the boards, a new
build re-verifies the top `LEAGUE_SEASON_CHECK_TOP` entries of every open board
(`server/src/seasons/seasons.ts`):

- all come out the same (verified, same board, same time) → the build joins the season;
- any differs → the season closes, its boards freeze as they stand, and a new season opens with the
  new build. A trigger in the database refuses every later write to a frozen board but an erasure.

The check is a sample. A difference that only a later run meets is caught when it arrives: the
**newest** build has to agree before a run is placed. If an older build of the same season verifies a
run the newest does not, the two have been shown to disagree, and the season turns then. That run is
told `season_closed`.

Builds stay loadable for `LEAGUE_GRACE_DAYS` after the next one arrived, so a page opened before a deploy
gets a true answer instead of "mismatch". A run whose build the service has never seen is asked to come
back in 15 minutes (`unknown_build`): the page was probably deployed first.

During a rolling deploy the old instance stops verifying once the new one has turned the season
(`superseded`, and `/healthz` says 503); it still answers reads.

## Routes

A device is a random key in `Authorization: Bearer <43 characters, base64url>`. Reading a board needs none.

| Route | |
|-------|---|
| `POST /v1/devices` `{name}` | Join, or change the name |
| `DELETE /v1/devices/me` | Leave: erases the device, its entries, runs and ghosts |
| `POST /v1/submissions` | 202 queued; 200 the same run again (the same answer) |
| `GET /v1/submissions/:id` | The sender's own: state, reason, what the re-simulation found |
| `GET /v1/boards/:key[?season=N]` | The first 50, and the caller's own entry |
| `GET /v1/boards/:key/rival` | The nearest time above the caller's that has a ghost |
| `GET /v1/entries/:id/ghost` | A `.wsghost` |
| `GET /v1/rivers`, `GET /v1/rivers/:hash` | This week's raced rivers; a river's level |
| `GET /healthz` | `{ok, state, season, queued, builds}`; 503 when it cannot verify |

An error is `{error, retryAfterSec?}` with a stable code. The board keys, limits and reply shapes are
`src/systems/runRecord/leagueContract.ts`, the one file both sides read.

## Settings

| Variable | Default | |
|----------|---------|---|
| `DATABASE_URL` | required | Postgres. A direct or session-mode connection: the service holds advisory locks, which a transaction-mode pooler breaks |
| `LEAGUE_DB_SSL` | `verify-full` (`off` for localhost) | `off` or `verify-full` |
| `LEAGUE_DB_CA` | | A CA file to verify the database's certificate with (Supabase's is a download in its dashboard) |
| `LEAGUE_ORIGINS` | none | The site's origins, comma-separated. Without it no page can call the service |
| `LEAGUE_TRUST_PROXY` | none | Addresses or CIDRs of the proxy in front. **Without it every player behind the proxy shares one address's limits**; never set it to more than the proxy, or callers can choose their address |
| `HOST`, `PORT` | `0.0.0.0`, 8787 | |
| `LEAGUE_DATA_DIR` | `data` | Builds and, with file storage, blobs. Must outlive a deploy |
| `LEAGUE_BUILDS_DIR` | `<data>/builds` | |
| `LEAGUE_SHIPPED_BUILDS` | | Bundles that came with this deploy, copied into the above at start (the image sets it) |
| `LEAGUE_GRACE_DAYS` | 14 | |
| `LEAGUE_SEASON_CHECK_TOP` | 5 | |
| `LEAGUE_WORKERS` | cores − 1 | Verifications at once |
| `LEAGUE_BLOBS` | `file` | `file` or `supabase` |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `LEAGUE_BUCKET` | bucket `league` | For `supabase`; the bucket must be private |
| `LEAGUE_LIMIT_REQUESTS_MINUTE` | 120 | Per address |
| `LEAGUE_LIMIT_DEVICES_HOUR` | 10 | New devices, per address |
| `LEAGUE_LIMIT_SUBMISSIONS_HOUR` | 20 | Per device |
| `LEAGUE_LIMIT_QUEUED_DEVICE` / `_TOTAL` | 3 / 500 | Waiting at once |
| `LEAGUE_LIMIT_CPU_DAY_SEC` | 1800 | Verification CPU, per device |

## Turning it on

Nothing here is switched on by merging: no service is hosted, and the deployed site has no league until
it is built with a URL.

1. **Database and storage.** Postgres: developed on 16, and CI runs 17. The service creates its own `league` schema and
   applies `server/migrations/` at start. On Supabase, use the direct or session-pooler connection
   string, `LEAGUE_DB_CA`, and a private bucket. Leave `league` out of the project's exposed schemas (row
   level security is on without policies in case it is not).
2. **The service.** From the repository root, at the commit the site is built from:

   ```bash
   docker build -f server/Dockerfile -t watershed-league .
   ```

   Run it with `/data` on a volume and TLS in front. A page on https can only call https.
3. **The site.** Build with `VITE_LEAGUE_URL=https://…` in the environment (`build_and_patch.py` passes it through;
   the Deploy workflow reads the repository variable of that name).
   `deploy.py` is unchanged.
4. **Check.** `pnpm verify:deploy` with the same variable set asks `/healthz` as the page would: the service is up,
   it allows the site's origin, and it has a build with the page's WASM and sim stamps.

Deploy the **service first** on a sim change, then the site. The other order works, but runs wait until
the service catches up.

## Moderation

```bash
pnpm --filter @watershed/league admin status
```

The operator's commands (in the image: `docker exec <container> node server/src/admin.ts status`), with the service's environment:

| Command | |
|---------|---|
| `status` | Seasons, builds, the week's verdicts with CPU per minute of run, recent failures |
| `entry <entry id>` | What an entry is and the submission behind it |
| `remove <entry id>` | Take one entry down |
| `block <entry id>` / `unblock` | The device behind an entry: its entries hide and it can send nothing |
| `block-river <hash>` / `unblock-river` | A river and its boards |
| `retry <submission id>` | Queue a `failed` submission again (three tries ended in the service's own error) |

Names are filtered to letters, digits and a few marks (`leagueLabel`), with no word list. A public board needs
someone who can run `block`.

## What the league does not claim

A verified entry means: **these inputs, on this river, in this build, produce this time.** A forged or
edited result cannot be ranked. It does not mean a person made the inputs in one sitting:

- **Tool-assisted runs verify.** Inputs a program chose, or stitched from many tries, are valid inputs.
- **Slow motion is invisible.** Playing at a lower speed only makes the wall clock longer, and a slow
  machine does that honestly. The game-speed assist has its own boards; a patched page does not say so.
- **The clock checks are filters on the client's own times.** A run shorter in wall time than its sim
  time, two runs of one device at once, or a daily run before its day are refused. A client that lies
  consistently passes.
- **A device is not a person.** A new key is a new player.
- **A river's hash is 32 bits.** The first level sent under a hash is the river; a second level made to
  share it is re-simulated on the first and does not verify.

## Cost

CPU per minute of run, 13 runs of 24 s to 2 min 45 s on 4 x64 cores, all busy (2026-12-28): median **3.7 s**, p95
**8.7 s**, against an allowance of 300 s. Loading the bundle and building the river is a fixed second or so, so
short runs cost the most per minute. A two-minute daily is about 5–10 s of one core.

The league jobs in CI print this for x64 and ARM on every run ("Verification time" in the job summary).

## Gates

- `server/test/` (`pnpm test:league`; the **League service** CI job, x64 and arm64, with a Postgres
  container): the campaign's committed record and every run the browser recorded in the determinism job verify to
  their own finish and SWE checksum; each with one step changed is rejected. Also a daily finish, a
  player river, forged claims, limits, erasure, moderation, and a sim change turning the season.
- `verification/league_smoke.mjs` (the **League smoke** CI job): a real-time browser run, sent after
  an outage, ranked, erased. Then axe-core over the league's screens (`A11Y_ONLY=league pnpm test:a11y`).
- **League service image**: `server/Dockerfile` starts on an empty database, answers `/healthz` and stops cleanly.
- `scripts/check-build-manifest.mjs`: a build without `VITE_LEAGUE_URL` holds no league code.
