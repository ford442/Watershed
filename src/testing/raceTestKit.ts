/** raceTestKit.ts — two race sessions on an in-memory line, for the unit tests (#671). */
import { DEFAULT_RUN_CONDITIONS } from '../systems/journey/runSessionTypes';
import { NO_ASSISTS } from '../systems/settings/access';
import { weatherHash, type RaceSide, type RaceTerms } from '../race/raceContract';
import type { RacePeer, RacePeerHandlers } from '../race/racePeer';
import { createRaceSession, type RaceEnv } from '../race/raceSession';
import type { PackedSdp } from '../race/sdp';

export const SDP: PackedSdp = {
  u: 'abcd',
  p: 'abcdefghijklmnopqrstuvwx',
  f: 'ab'.repeat(32),
  s: 'actpass',
  c: [['192.168.1.20', 50_000, 2_113_937_151, 'host']],
};

export const TERMS: RaceTerms = {
  mapId: 'meander',
  mapRevision: 'aaaa1111',
  river: null,
  seed: 1234,
  launchHour: 6,
  conditions: DEFAULT_RUN_CONDITIONS,
  weather: weatherHash(DEFAULT_RUN_CONDITIONS),
  assists: 0,
  gameSpeed: 1,
};

export const SIDE: RaceSide = { map: { id: 'meander' }, mapRevision: 'aaaa1111', river: null, assists: NO_ASSISTS };

export interface Line {
  /** Deliver everything in flight, and what it sets off. */
  settle(): void;
  /** The connection fails for both. */
  cut(): void;
  /** Poses are lost from now on. */
  losePoses: boolean;
}

/** Two pages with a line between them that delivers when told to. `clock.now` is both pages' time, the guest's `skew` ms on. */
export function twoPages({ skew = 0, host = {}, guest = {} }: { skew?: number; host?: Partial<RaceEnv>; guest?: Partial<RaceEnv> } = {}) {
  const clock = { now: 1_000 };
  const handlers: (RacePeerHandlers | null)[] = [null, null];
  let queue: (() => void)[] = [];
  const line: Line = {
    settle() {
      while (queue.length > 0) {
        const now = queue;
        queue = [];
        for (const deliver of now) deliver();
      }
    },
    cut() {
      queue = [];
      for (const it of handlers) it?.onLost();
    },
    losePoses: false,
  };
  const peerOf = (me: 0 | 1) => (_offer: PackedSdp | null, mine: RacePeerHandlers): RacePeer => {
    handlers[me] = mine;
    const them = () => handlers[1 - me];
    return {
      local: Promise.resolve(SDP),
      accept: () => {
        queue.push(() => handlers.forEach((it) => it?.onOpen()));
        return Promise.resolve();
      },
      send: (text) => void queue.push(() => them()?.onMessage(text)),
      sendPose: (data) => {
        if (!line.losePoses) queue.push(() => them()?.onPose(data));
      },
      close: () => {
        handlers[me] = null;
      },
    };
  };
  const env = (me: 0 | 1, more: Partial<RaceEnv>): RaceEnv => ({
    now: () => clock.now + (me === 1 ? skew : 0),
    build: '16.abc.def',
    page: { origin: 'https://game.test', pathname: '/' },
    createPeer: peerOf(me),
    assists: () => NO_ASSISTS,
    resolve: () => ({ side: SIDE, river: null }),
    ...more,
  });
  return { clock, line, a: createRaceSession(env(0, host)), b: createRaceSession(env(1, guest)) };
}

/** Invite, answer, connect: both in the lobby. */
export async function meet(pages: ReturnType<typeof twoPages>): Promise<void> {
  const { a, b, line } = pages;
  a.setTerms(TERMS, null);
  a.invite();
  await Promise.resolve();
  b.open(a.getState().link!);
  b.join();
  await Promise.resolve();
  a.open(b.getState().link!);
  line.settle();
}
