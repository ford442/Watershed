/**
 * English for the service-worker toast (ServiceWorkerToast chunk, #597 E.2). Not in the
 * entry: the toast mounts only when a new version waits or the game has just become
 * playable offline, and registers this part (`registerEnglish`) at module load. es / fr
 * hold these keys too. Every `.aria` name starts with its button's visible label
 * (WCAG 2.5.3, axe `label-content-name-mismatch`).
 */
export const platform = {
  'platform.region': 'Game updates',
  'platform.update.ready': 'A new version of Watershed is ready.',
  'platform.update.reload': 'Reload',
  'platform.update.reload.aria': 'Reload now to play the new version',
  'platform.update.later': 'Later',
  'platform.update.later.aria': 'Later: keep playing this version until the next visit',
  'platform.offline.ready': 'Watershed is ready to play offline.',
  'platform.offline.ok': 'OK',
  'platform.offline.ok.aria': 'OK, dismiss the offline notice',
} as const;
