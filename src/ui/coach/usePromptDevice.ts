/**
 * usePromptDevice — whose bindings to name: the device the InputHub last heard
 * from, a script's declared device, and before any input the screen's own kind.
 */
import { useInputStore } from '../../input/InputHub';
import { getScriptedDevice } from '../../input/scriptedRun';
import { isTouchInputMode } from '../../input/touchMode';
import type { PromptDevice } from './controlTable';

export function usePromptDevice(): PromptDevice {
  const source = useInputStore((s) => s.activeSourceId);
  const id = source === 'scripted' ? getScriptedDevice() : source;
  if (id === 'gamepad' || id === 'touch') return id;
  if (id === 'keyboard-mouse') return 'keyboard';
  return isTouchInputMode() ? 'touch' : 'keyboard';
}
