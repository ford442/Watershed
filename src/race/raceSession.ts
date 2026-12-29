/**
 * raceSession.ts — the race room (#671): two pages from the invite to the rematch.
 *
 *   idle       nobody is here
 *   inviting   host: the invite is out, waiting for the answer
 *   answering  guest: the answer is out, waiting for the host to take it
 *   lobby      connected: the river, each player's vehicle, ready
 *   loading    both ready: each page builds its own world
 *   racing     the start time is known: the countdown, then this page's run
 *   over       this page's run has ended (finished or void); its world is still up
 *
 * The host leads: it names the terms, starts the loading when both are ready, and sets the start.
 * Everything a race needs of a player's run is what the run clock and the page's events report
 * (RaceStage.tsx); everything that comes in from the other side ends in this module's state and in
 * the remote track. Neither is read by the sim (scripts/check-dependency-direction.mjs), so each
 * run is the run it would be alone.
 *
 * The page's own things (its clock, connection, build, assists, river lookup) come in through
 * `RaceEnv`, so raceSession.test.ts races two of these against each other in one process.
 */
import type { UserRiver } from '../systems/map/userRiverSession';
import type { GhostSample } from '../systems/ghost/ghostCodec';
import type { AssistSettings } from '../systems/settings/access';
import type { VehicleKind } from '../vehicles/vehicleKind';
import { createClockSync } from './clockSync';
import { createPoseSender, readPosePacket, type PoseSender } from './poseStream';
import { judgeTerms, sameAssists, type RaceRefusal, type RaceSide, type RaceTerms } from './raceContract';
import { raceGap, type RaceGap, type RaceProgress, type RaceSplit } from './raceGap';
import { newRoomId, raceLink, readRaceLink, type RaceLinkProblem, type RaceSignal } from './raceLink';
import type { RacePeer, RacePeerHandlers } from './racePeer';
import { readRaceMessage, type RaceMessage, type RunStanding } from './raceProtocol';
import { createRemoteTrack, type RemoteTrack } from './remoteTrack';
import type { PackedSdp } from './sdp';

/** From both worlds being up to the first step. */
export const COUNTDOWN_MS = 3_500;
const HEARTBEAT_MS = 500;
/** No word for this long is said so; for this long is the end of the line. */
const QUIET_MS = 3_000;
const GONE_MS = 20_000;

export type RacePhase = 'idle' | 'inviting' | 'answering' | 'lobby' | 'loading' | 'racing' | 'over';

export type RaceProblem =
  | RaceLinkProblem
  /** An answer to another room's invite, or to none. */
  | 'other-room'
  /** The invite is from a page on another version of the game. */
  | 'build'
  /** This browser has no WebRTC, or would not describe a connection. */
  | 'unsupported'
  /** The two networks would not let each other in. */
  | 'unreachable'
  | 'lost'
  /** The friend closed the room. */
  | 'gone'
  /** One of the two worlds never came up. */
  | 'not-started';

export interface RunState {
  splits: readonly RaceSplit[];
  finishMs: number | null;
  standing: RunStanding;
}

export interface RaceState {
  phase: RacePhase;
  role: 'host' | 'guest' | null;
  /** What to send the friend: the invite, or the answer to theirs. Null while it is being made. */
  link: string | null;
  /** Why the room is empty, or the last link was no use. */
  problem: RaceProblem | null;
  /** An opened invite, waiting for the player to join it. */
  invite: RaceSignal | null;
  line: 'none' | 'ok' | 'quiet' | 'lost';
  terms: RaceTerms | null;
  river: UserRiver | null;
  /** Why these two pages cannot race as they are, and whose page said so. */
  refusal: { reason: RaceRefusal; by: 'me' | 'them' } | null;
  vehicle: VehicleKind;
  ready: boolean;
  /** The friend's picks; null while they are not in the lobby. */
  friend: { vehicle: VehicleKind; ready: boolean } | null;
  /** The friend's vehicle in the race that is on, or was last. */
  friendRaced: VehicleKind;
  race: number;
  /** This page's world is up; the start waits for the friend's. */
  worldUp: boolean;
  /** The first step, on this page's clock (performance.now). */
  startAt: number | null;
  mine: RunState;
  theirs: RunState;
  /** My last race's `.wsrun`; null when it has none. */
  record: string | null;
}

export interface RaceEnv {
  now(): number;
  /** `buildKey()` of this page. */
  build: string;
  page: { origin: string; pathname: string };
  createPeer(offer: PackedSdp | null, handlers: RacePeerHandlers): RacePeer;
  assists(): Readonly<AssistSettings>;
  resolve(terms: RaceTerms, level: string | null, assists: Readonly<AssistSettings>): { side: RaceSide; river: UserRiver | null };
}

const RUN_AHEAD: RunState = { splits: [], finishMs: null, standing: 'racing' };

const EMPTY: RaceState = {
  phase: 'idle',
  role: null,
  link: null,
  problem: null,
  invite: null,
  line: 'none',
  terms: null,
  river: null,
  refusal: null,
  vehicle: 'runner',
  ready: false,
  friend: null,
  friendRaced: 'runner',
  race: 0,
  worldUp: false,
  startAt: null,
  mine: RUN_AHEAD,
  theirs: RUN_AHEAD,
  record: null,
};

export function createRaceSession(env: RaceEnv) {
  let state = EMPTY;
  const listeners = new Set<() => void>();
  let peer: RacePeer | null = null;
  let opened = false;
  let room = '';
  let clock = createClockSync();
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let heard = 0;
  let beat = 0;
  /** The terms' level as it was sent, for judging them again. */
  let level: string | null = null;
  let sender: PoseSender | null = null;
  let track: RemoteTrack = createRemoteTrack();
  let myMs = 0;
  let myKey: string | null = null;
  let theirKey: string | null = null;

  const set = (next: Partial<RaceState>) => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };
  const say = (message: RaceMessage) => peer?.send(JSON.stringify(message));

  // --- the line ---------------------------------------------------------------

  const hangUp = () => {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
    peer?.close();
    peer = null;
    opened = false;
  };

  /** The friend is out of reach. A run that has its start goes on; anything short of that is off. */
  const lose = (problem: RaceProblem) => {
    hangUp();
    const running = state.phase === 'racing' || state.phase === 'over';
    set({
      ...(running ? {} : { phase: 'idle' as const, role: null }),
      line: 'lost',
      link: null,
      problem,
      ready: false,
      friend: null,
      refusal: null,
    });
  };

  const beatOnce = () => {
    const now = env.now();
    // This page was the one asleep (a world mounting, a hidden tab): what came in is still in the queue.
    if (now - beat > HEARTBEAT_MS * 4) heard = now;
    beat = now;
    const silent = now - heard;
    // A world mounting can hold a page's thread longer than that; its connection says if it is gone.
    if (silent > GONE_MS && state.phase !== 'loading') {
      lose('lost');
      return;
    }
    const line = silent > QUIET_MS ? 'quiet' : 'ok';
    if (line !== state.line) set({ line });
    say({ t: 'ping', at: now });
  };

  const connect = (offer: PackedSdp | null, role: 'host' | 'guest') => {
    hangUp();
    clock = createClockSync();
    const { vehicle, terms, river } = state;
    set({ ...EMPTY, vehicle, ...(role === 'host' ? { phase: 'inviting', terms, river } : { phase: 'answering' }), role });
    const made: { peer: RacePeer | null } = { peer: null };
    /** A closed room's connection may still be finishing: only the current one is heard. */
    const current = () => peer !== null && peer === made.peer;
    try {
      made.peer = env.createPeer(offer, {
        onOpen: () => {
          if (!current()) return;
          opened = true;
          heard = beat = env.now();
          heartbeat = setInterval(beatOnce, HEARTBEAT_MS);
          set({ phase: 'lobby', line: 'ok', link: null, problem: null });
          say({ t: 'hello', build: env.build });
          for (let i = 0; i < 4; i += 1) say({ t: 'ping', at: env.now() });
        },
        onMessage: (text) => {
          if (!current()) return;
          heard = env.now();
          const message = readRaceMessage(text);
          if (message) hear(message);
        },
        onPose: (data) => {
          if (!current()) return;
          heard = env.now();
          const packet = readPosePacket(data);
          if (packet && packet.race === state.race) track.push(packet, env.now());
        },
        onLost: () => {
          if (current()) lose(opened ? 'lost' : 'unreachable');
        },
      });
    } catch {
      lose('unsupported');
      return;
    }
    peer = made.peer;
    peer.local.then(
      (sdp) => {
        if (current()) set({ link: raceLink({ kind: offer ? 'answer' : 'offer', room, build: env.build, sdp }, env.page) });
      },
      () => {
        if (current()) lose('unsupported');
      },
    );
  };

  // --- the lobby ----------------------------------------------------------------

  /** Where I stand on the terms: my picks, and the reason when they are no good to me. */
  const announce = () => {
    say({ t: 'lobby', vehicle: state.vehicle, ready: state.ready });
    if (state.refusal?.by === 'me') say({ t: 'refuse', reason: state.refusal.reason });
  };

  const judge = (terms: RaceTerms) => {
    const { side, river } = env.resolve(terms, level, env.assists());
    const reason = judgeTerms(terms, side);
    set({ terms, river, refusal: reason && { reason, by: 'me' } });
  };

  const sendTerms = () => {
    if (state.role === 'host' && state.terms) say({ t: 'terms', terms: state.terms, level });
  };

  const load = (race: number) => {
    track = createRemoteTrack();
    sender = createPoseSender(race);
    myMs = 0;
    myKey = null;
    theirKey = null;
    set({
      phase: 'loading',
      race,
      ready: false,
      friend: null,
      friendRaced: state.friend?.vehicle ?? state.friendRaced,
      worldUp: false,
      startAt: null,
      mine: RUN_AHEAD,
      theirs: RUN_AHEAD,
      record: null,
      problem: null,
    });
  };

  /** Host: both are here, ready, and of one mind. */
  const loadWhenReady = () => {
    if (state.role !== 'host' || state.phase !== 'lobby' || state.refusal || !state.ready || !state.friend?.ready) return;
    say({ t: 'load', race: state.race + 1 });
    load(state.race + 1);
  };

  /** Both worlds are up. The host sees that they are one river, and sets the start. */
  const startWhenLoaded = () => {
    if (state.phase !== 'loading' || myKey === null || theirKey === null) return;
    if (myKey !== theirKey) {
      if (state.role === 'host') say({ t: 'refuse', reason: 'key' });
      console.warn(`[race] two rivers under one set of terms\n  mine:   ${myKey}\n  theirs: ${theirKey}`);
      set({ phase: 'lobby', refusal: { reason: 'key', by: 'me' } });
      return;
    }
    if (state.role !== 'host') return;
    const at = env.now() + COUNTDOWN_MS;
    say({ t: 'start', race: state.race, at });
    set({ phase: 'racing', startAt: at });
  };

  // --- what the friend says -------------------------------------------------------

  const theirRun = (race: number, next: Partial<RunState>) => {
    if (race === state.race) set({ theirs: { ...state.theirs, ...next } });
  };

  const hear = (m: RaceMessage) => {
    switch (m.t) {
      case 'hello':
        if (m.build !== env.build) set({ refusal: { reason: 'build', by: 'me' } });
        else {
          sendTerms();
          announce();
        }
        break;
      case 'terms':
        if (state.role !== 'guest' || state.refusal?.reason === 'build') break;
        level = m.level;
        set({ ready: false });
        judge(m.terms);
        announce();
        break;
      case 'refuse':
        // Mid-load it is the end of this start; a run already has its start, and keeps it.
        if (state.phase === 'racing' || state.phase === 'over') break;
        set({ phase: 'lobby', ready: false, refusal: { reason: m.reason, by: 'them' } });
        break;
      case 'lobby':
        set({ friend: { vehicle: m.vehicle, ready: m.ready }, ...(state.refusal?.by === 'them' && { refusal: null }) });
        loadWhenReady();
        break;
      case 'load':
        if (state.role === 'guest' && state.phase === 'lobby') load(m.race);
        break;
      case 'loaded':
        if (m.race !== state.race) break;
        theirKey = m.key;
        startWhenLoaded();
        break;
      case 'start':
        if (state.role !== 'guest' || m.race !== state.race || state.phase !== 'loading') break;
        set({ phase: 'racing', startAt: clock.toLocal(m.at) ?? env.now() + COUNTDOWN_MS });
        break;
      case 'split':
        if (state.theirs.splits.some((s) => s.segment === m.segment)) break;
        theirRun(m.race, { splits: [...state.theirs.splits, { segment: m.segment, tMs: m.tMs }] });
        break;
      case 'finish':
        theirRun(m.race, { finishMs: m.timeMs });
        break;
      case 'standing':
        theirRun(m.race, { standing: m.standing });
        // Their world is not coming, or they left it before the start: there is no race to wait for.
        if (m.race === state.race && state.phase === 'loading' && (m.standing === 'void' || m.standing === 'left')) {
          set({ phase: 'lobby', problem: 'not-started' });
        }
        break;
      case 'ping':
        say({ t: 'pong', at: m.at, now: env.now() });
        break;
      case 'pong':
        clock.pong(m.at, m.now, env.now());
        break;
      case 'bye':
        lose('gone');
        break;
    }
  };

  const isMyAnswer = (signal: RaceSignal) => signal.kind === 'answer' && state.phase === 'inviting' && signal.room === room;

  const raceIsOn = () => state.phase === 'loading' || state.phase === 'racing';

  /** Where both runs are, on their own clocks: what the gap is read off, per frame. */
  const progress = (): { mine: RaceProgress; theirs: RaceProgress } => {
    const { mine, theirs } = state;
    return {
      mine: { splits: mine.splits, finishMs: mine.finishMs, nowMs: mine.finishMs ?? myMs },
      theirs: { splits: theirs.splits, finishMs: theirs.finishMs, nowMs: theirs.finishMs ?? track.newestMs() },
    };
  };

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** Host a room: its invite is `link` once it is made. */
    invite() {
      room = newRoomId();
      connect(null, 'host');
    },
    /** Is this link the answer this room is waiting for? */
    awaits(text: string): boolean {
      const read = readRaceLink(text);
      return read.ok && isMyAnswer(read.signal);
    },
    isAnswer(text: string): boolean {
      const read = readRaceLink(text);
      return read.ok && read.signal.kind === 'answer';
    },
    /** A link the player opened or pasted: an invite waits to be joined, an answer connects the room it is for. */
    open(text: string): void {
      const read = readRaceLink(text);
      if (!read.ok) {
        set({ problem: read.problem });
        return;
      }
      const { signal } = read;
      if (isMyAnswer(signal)) {
        set({ problem: null });
        peer?.accept(signal.sdp).catch(() => set({ problem: 'damaged' }));
      } else if (signal.kind === 'answer') {
        set({ problem: 'other-room' });
      } else if (state.line !== 'ok' && state.line !== 'quiet') {
        // An invite, and no friend here already.
        set(signal.build === env.build ? { invite: signal, problem: null } : { invite: null, problem: 'build' });
      }
    },
    /** Join the opened invite: this page's answer is `link` once it is made. */
    join() {
      const { invite } = state;
      if (!invite) return;
      room = invite.room;
      connect(invite.sdp, 'guest');
    },
    /** Close the room. `now`: the page itself is going, and will not be there to close it later. */
    leave(now = false) {
      const leaving = peer;
      say({ t: 'bye' });
      if (leaving && opened && !now) {
        // The goodbye has to leave before the connection does.
        peer = null;
        setTimeout(() => leaving.close(), 300);
      }
      hangUp();
      set({ ...EMPTY, vehicle: state.vehicle });
    },

    /** Host: race here. Nobody is ready for a river they have not seen. */
    setTerms(terms: RaceTerms, river: UserRiver | null) {
      if (state.role === 'guest' || state.refusal?.reason === 'build') return;
      level = river && JSON.stringify(river.level);
      set({ terms, river, ready: false, refusal: null, friend: state.friend && { ...state.friend, ready: false } });
      if (state.phase === 'lobby') sendTerms();
    },
    pickVehicle(vehicle: VehicleKind) {
      if (vehicle === state.vehicle) return;
      set({ vehicle, ready: false });
      if (state.phase === 'lobby') announce();
    },
    setReady(ready: boolean) {
      if (state.phase !== 'lobby' || (ready && (state.refusal || !state.terms))) return;
      set({ ready });
      announce();
      loadWhenReady();
    },
    /** The player's assists changed: the host's are the terms, the guest's are held to them. */
    assistsChanged() {
      if (state.phase !== 'lobby' || !state.terms || state.refusal?.reason === 'build') return;
      if (state.role === 'guest') {
        const was = state.refusal?.reason ?? null;
        judge(state.terms);
        if ((state.refusal?.reason ?? null) === was) return;
        set({ ready: false });
        announce();
      }
    },
    /** The terms' assists, against mine now: what the host has to send again. */
    termsAreStale: () => state.role === 'host' && state.terms !== null && !sameAssists(state.terms, env.assists()),

    // --- my run (RaceStage.tsx) ---

    worldReady(key: string) {
      myKey = key;
      set({ worldUp: true });
      say({ t: 'loaded', race: state.race, key });
      startWhenLoaded();
    },
    startAt: () => state.startAt,
    step(steps: number, ms: number, pose: GhostSample | null) {
      myMs = ms;
      const packet = pose && sender?.sample(steps, pose);
      if (packet) peer?.sendPose(packet);
    },
    split(segment: number, tMs: number) {
      if (state.phase !== 'racing' || state.mine.splits.some((s) => s.segment === segment)) return;
      set({ mine: { ...state.mine, splits: [...state.mine.splits, { segment, tMs }] } });
      say({ t: 'split', race: state.race, segment, tMs });
    },
    finished(timeMs: number, record: string | null) {
      set({ phase: 'over', mine: { ...state.mine, finishMs: timeMs, standing: 'racing' }, record });
      say({ t: 'finish', race: state.race, timeMs });
    },
    standing(standing: RunStanding) {
      if (!raceIsOn() || state.mine.standing === standing) return;
      say({ t: 'standing', race: state.race, standing });
      set({
        mine: { ...state.mine, standing },
        // A run that stops counting goes on alone; a world that never came up has none to go on with.
        ...(standing === 'void' && (state.phase === 'loading' ? { phase: 'lobby', problem: 'not-started' } : { phase: 'over' })),
      });
    },
    /** This page is back on its menu: in the lobby again, if there is one. */
    returned() {
      if (raceIsOn()) {
        set({ mine: { ...state.mine, standing: 'left' } });
        say({ t: 'standing', race: state.race, standing: 'left' });
      }
      if (state.line === 'lost' || !peer) {
        set({ phase: 'idle', role: null });
        return;
      }
      if (state.phase !== 'lobby') set({ phase: 'lobby', ready: false });
      announce();
    },

    // --- readings, per frame ---

    track: () => track,
    gap(): RaceGap | null {
      const { mine, theirs } = progress();
      return raceGap(mine, theirs);
    },
    roundTrip: () => clock.roundTrip(),
  };
}
