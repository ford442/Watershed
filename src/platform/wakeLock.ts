/**
 * wakeLock.ts — keep the screen on while a run is being played. A gamepad or
 * touch player sends the page nothing the OS counts as activity, so without it
 * the screen dims mid-run.
 *
 * The lock is held only while the page is visible: the browser drops it when the
 * page is hidden, and it is asked for again when the page comes back. A refusal
 * (battery saver) is not retried until then.
 */

export type WakeLockNavigator = Partial<Pick<Navigator, 'wakeLock'>>;

/** Hold the screen awake until the returned release is called. */
export function holdWakeLock(nav: WakeLockNavigator = navigator, doc: Document = document): () => void {
  let sentinel: WakeLockSentinel | null = null;
  let asking = false;
  let released = false;
  const drop = (held: WakeLockSentinel) => {
    void held.release().catch(() => {});
  };
  const take = () => {
    const lock = nav.wakeLock;
    if (!lock || released || asking || sentinel || doc.visibilityState !== 'visible') return;
    asking = true;
    lock.request('screen').then(
      (held) => {
        asking = false;
        // Released, or hidden, while the browser was deciding.
        if (released || doc.visibilityState !== 'visible') {
          drop(held);
          return;
        }
        sentinel = held;
        held.addEventListener('release', () => {
          if (sentinel === held) sentinel = null;
        });
      },
      () => {
        asking = false;
      },
    );
  };
  const onVisibility = () => {
    if (doc.visibilityState === 'visible') {
      take();
    } else if (sentinel) {
      drop(sentinel);
      sentinel = null;
    }
  };
  doc.addEventListener('visibilitychange', onVisibility);
  take();
  return () => {
    released = true;
    doc.removeEventListener('visibilitychange', onVisibility);
    if (sentinel) drop(sentinel);
    sentinel = null;
  };
}
