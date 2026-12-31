import { useSyncExternalStore } from 'react';
import { gameEvents } from '../../systems/events/GameEvents';
import { getExpeditionView, type ExpeditionView } from '../../systems/expedition/expeditionRun';

const subscribe = (changed: () => void) => gameEvents.on('expedition-view', changed);
const version = () => getExpeditionView().version;

/** The run's expedition, re-rendered when anything but its warmth and clock changes (poll those). */
export function useExpeditionView(): Readonly<ExpeditionView> {
  useSyncExternalStore(subscribe, version, version);
  return getExpeditionView();
}
