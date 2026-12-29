/**
 * clockSync.ts — the other page's clock on this one's, from pings (#671).
 *
 * A pong carries the peer's clock at the moment it answered; half the round trip is how old that
 * reading is. The offset is read off the quickest round trip of the last few, the one with the
 * least room to be wrong in. Good to a few milliseconds on a home line: the countdown ends
 * together, and nothing else depends on it (a run's time is counted in its own steps).
 */
const KEPT = 16;

export interface ClockSync {
  /** A pong to a ping sent at `sentAt`, answered when the peer's clock read `theirs`, back at `now`. */
  pong(sentAt: number, theirs: number, now: number): void;
  /** A time on the peer's clock, on this page's; null before the first pong. */
  toLocal(theirs: number): number | null;
  /** The quickest recent round trip, ms. */
  roundTrip(): number | null;
}

export function createClockSync(): ClockSync {
  const samples: { trip: number; offset: number }[] = [];
  const best = () => samples.reduce<(typeof samples)[number] | null>((a, b) => (a && a.trip <= b.trip ? a : b), null);
  return {
    pong(sentAt, theirs, now) {
      const trip = now - sentAt;
      if (trip < 0) return;
      samples.push({ trip, offset: theirs - (sentAt + now) / 2 });
      if (samples.length > KEPT) samples.shift();
    },
    toLocal(theirs) {
      const it = best();
      return it && theirs - it.offset;
    },
    roundTrip: () => best()?.trip ?? null,
  };
}
