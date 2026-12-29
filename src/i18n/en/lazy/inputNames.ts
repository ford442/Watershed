/**
 * English for the names of keys, mouse buttons and pad controls. Not in the entry:
 * `ui/settingsPanel/bindingLabel.ts` registers it, so whatever chunk names a binding
 * (the Options panel, the coach's prompts, the controls page) has them. es / fr hold
 * these keys too.
 */
export const inputNames = {
  'settings.input.mouseLeft': 'Left Click',
  'settings.input.mouseMiddle': 'Middle Click',
  'settings.input.mouseRight': 'Right Click',
  'settings.input.space': 'Space',
  'settings.input.padBack': 'Back',
  'settings.input.padStart': 'Start',
  'settings.input.dpadUp': 'D-pad ↑',
  'settings.input.dpadDown': 'D-pad ↓',
  'settings.input.dpadLeft': 'D-pad ←',
  'settings.input.dpadRight': 'D-pad →',
  'settings.input.leftStick': 'Left Stick {arrow}',
  'settings.input.rightStick': 'Right Stick {arrow}',
  'settings.input.button': 'Button {n}',
  'settings.input.axis': 'Axis {n}{sign}',
} as const;
