/**
 * answerHandoff.ts — an answer opened in the wrong tab (#671).
 *
 * The friend's answer comes back as a link, and clicking a link opens a tab of its own; the room
 * it answers is in the tab that made the invite. The new tab offers the link to this browser's
 * other tabs of the game, and the one that is waiting for it takes it.
 */
const CHANNEL = 'watershed-race';
const TAKEN_WITHIN_MS = 1_000;

type Note = { offer: string } | { taken: string };

/** Offer `link` to the other tabs. True once one has taken it. */
export function handOver(link: string): Promise<boolean> {
  const channel = new BroadcastChannel(CHANNEL);
  return new Promise<boolean>((resolve) => {
    const timer = window.setTimeout(() => resolve(false), TAKEN_WITHIN_MS);
    channel.onmessage = ({ data }: MessageEvent<Note>) => {
      if (!('taken' in data) || data.taken !== link) return;
      window.clearTimeout(timer);
      resolve(true);
    };
    channel.postMessage({ offer: link } satisfies Note);
  }).finally(() => channel.close());
}

/** Take the links other tabs offer that `awaits` says are for this one. */
export function onHandOver(awaits: (link: string) => boolean, take: (link: string) => void): () => void {
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = ({ data }: MessageEvent<Note>) => {
    if (!('offer' in data) || typeof data.offer !== 'string' || !awaits(data.offer)) return;
    channel.postMessage({ taken: data.offer } satisfies Note);
    take(data.offer);
  };
  return () => channel.close();
}
