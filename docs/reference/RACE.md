# Race a friend — a live race over WebRTC, no server (#671, stage A)

Two pages, one river, at the same time. Each page plays its own run; the other player's boat is a
ghost that is still being driven. The two are connected directly (WebRTC data channels), and the
connection is set up by hand, with a link each way, so there is no service to run.

The code is `src/race/`, one lazy chunk (`raceRoom-*.js`) fetched when the player opens it.

## From the invite to the rematch

1. **Start menu → RACE A FRIEND.** The host picks the river (the menu's map, Today's River or a
   river of its own) and makes an invite: a link, `#race=…`, also shown as a QR code.
2. The friend opens it, presses JOIN THE RACE, and sends the answer it gets back the same way.
   Nothing connects before that press.
3. The host opens the answer, or pastes it. An answer opened in a new tab is handed to the tab that
   made the invite (`answerHandoff.ts`, a `BroadcastChannel`).
4. **Lobby**: each picks a vehicle and presses READY. Both worlds load, then one countdown.
5. The run, with the gap in the HUD; the results with both times and the splits side by side.
6. **REMATCH** goes back to the lobby on the same connection.

## The signalling

A link holds what the connection needs and nothing else: ICE credentials, the DTLS fingerprint and
the addresses (`sdp.ts`), the room's id, and the build's key. About 280 characters. It is a
stranger's text when it comes in, so every field is checked against its own character set before a
session description is written around it.

- **A link shows an address.** It contains the network addresses the two browsers connect at (a
  browser may hide the local one behind an `.local` name). It is for the friend, not for posting.
- **An invite is for one friend and one answer**, and dies with its tab.
- **STUN, no relay.** Google's and Cloudflare's public STUN servers are asked what address the page
  is seen at. They see that address and nothing of the race. Two networks that both refuse
  connections from outside cannot be joined without a relay (TURN), and there is none; the lobby
  says so. Two pages on one network need neither.

## What has to match

`raceContract.ts`. The host sends the terms once connected: map and revision, or a player's river
with its level, seed, launch hour, weather script hash, `SIM_FINGERPRINT` with the WASM ABI and
binary, and assists. The guest judges them against its own page and refuses with a reason that both
screens show (`build`, `map`, `river`, `weather`, `assists`). A river's level goes through the
validator a stranger's file does.

Terms are what was meant. When both worlds are up, each page also sends the key of the run it
actually built (`runKey`), and there is no countdown unless the two are equal.

Not in the terms: the vehicle, and the graphics preset. A preset sets the water window's grid, so
two presets run on slightly different water. Each run still verifies on its own.

## The clock

A race runs on the **run clock** ([`RUN_RECORD.md`](./RUN_RECORD.md), *The run clock*), as a league
run does. A run's time is its own steps × 1/60 s from the shared start, so splits and finishes
compare whatever the two machines and the line did. The start is agreed on the host's clock; the
offset between the two comes from pings (`clockSync.ts`) and is good to a few milliseconds. It
only decides when each countdown ends.

- A machine that cannot keep up plays in slow motion, and its run is not longer for it.
- **A pause** stops that player's clock, and the friend is told. It cannot be prevented on a page,
  and it costs the friend a wait at the finish, not the race.
- Changing the quality or an assist mid-race voids that run, and the friend is told.

## On the wire

| Channel | What |
|---------|------|
| `talk`, reliable and ordered | JSON messages (`raceProtocol.ts`): terms, lobby, load / loaded, start, split, finish, standing, ping. Checked field by field on the way in. |
| `poses`, unordered, never resent | 20 Hz: the last three samples in the `.wsghost` sample codec (`poseStream.ts`), so a lost packet is covered by the next. Inputs are not in them. |

The friend's boat is drawn 0.12 s behind its newest sample (`remoteTrack.ts`), by the renderer
recorded ghosts use (`components/GhostBody.tsx`). It has no collider.

## The sim never sees the friend

This is what keeps a race run a valid run on its own:

- `scripts/check-dependency-direction.mjs` bans `src/race/` from `src/sim`, `src/systems`,
  `src/physics`, `src/vehicles` and `src/terrain`. Nothing the sim runs can import the remote track.
- The run clock is the only thing the race holds on the run, and what it hands over is a start time.
- The `.wsrun` each page saves verifies headless, where there is no friend. `pnpm test:race-smoke`
  checks that for both.

## The gap

Mine minus theirs, so minus is ahead (`raceGap.ts`). At a split both have passed it is exact. Once
one boat has passed a split the other has not, the other is behind by at least the time since, and
the readout grows from there.

## When the line goes

| | |
|---|---|
| Nothing heard for 3 s | "Connection unsteady"; the boat waits where it was |
| The connection fails, or 20 s of nothing (not while a world loads) | "Connection lost". The boat stays as a ghost of its last samples, and the run goes on to its finish and its record |
| The friend quits or closes the page | Said as that, at once |

## What a race counts for

- **River Stones, unlocks, history, best ghosts**: yes, as any finished run.
- **The Ghost League** ([`LEAGUE_PRIVACY.md`](./LEAGUE_PRIVACY.md)): only when the player ticks the box in the
  lobby. It is there for a device that has joined, on a river that has a board (Today's River or a
  player's river), and starts unticked. Each player's box is its own.
- **SAVE RUN RECORD** on the results gives the run's `.wsrun`:

```bash
pnpm campaign --verify watershed-race-meander.wsrun
pnpm campaign --verify watershed-race-meander.wsrun --river my.wsriver   # a player's river
```

## Payload

The chunk is not precached (`PRECACHE_OPT_IN`): a race needs a network. Its ceiling is `raceMaxBytes`
in `build-budget.json`, and `check-build-manifest.mjs` fails if it is modulepreloaded.

## Checks

- `src/race/*.test.ts`: links and session descriptions (round trip, damage, hostile text), terms and
  refusals, the gap, the pose stream under loss and reordering, and two whole sessions raced
  against each other in one process on a fake line (`src/testing/raceTestKit.ts`).
- `pnpm test:race-smoke` (needs a build): two Chromium processes over loopback WebRTC, from the
  invite to a rematch with a friend who vanishes. Both `.wsrun`s have to verify and both gap
  readouts have to be the difference of the two records. Writes `verification/output/race-smoke/`.

## Not here: stage B

Shared water (one simulation in lockstep, boats that push each other's river) and a tandem raft wait
for the sim thread (#661, [`ADR_SIM_THREAD.md`](./ADR_SIM_THREAD.md)), and start with a decision
record of their own. Nothing in stage A steps two bodies in one world. More than two players, and a
relay for networks that cannot be joined, are not here either.
