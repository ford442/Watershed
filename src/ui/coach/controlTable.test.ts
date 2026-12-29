/**
 * The binding table names what the InputHub's sources read, so a rebind changes
 * the prompt, and every device says something for what it can do.
 */
import { describe, expect, it } from 'vitest';
import { t } from '../../i18n/i18n';
import { DEFAULT_BINDINGS, DEFAULT_PAD_BINDINGS } from '../../systems/settings/settingsDerive';
import { controlKeys, type DeviceBindings } from './controlTable';

const bindings: DeviceBindings = { keys: DEFAULT_BINDINGS, pad: DEFAULT_PAD_BINDINGS };

describe('controlKeys', () => {
  it('names each device’s own binding for a control', () => {
    expect(controlKeys('jump', 'keyboard', bindings, t)).toEqual(['Space']);
    expect(controlKeys('jump', 'gamepad', bindings, t)).toEqual(['A']);
    expect(controlKeys('jump', 'touch', bindings, t)).toEqual(['JUMP button']);
    expect(controlKeys('paddleLeft', 'keyboard', bindings, t)).toEqual(['Q']);
    expect(controlKeys('paddleLeft', 'gamepad', bindings, t)).toEqual(['LT']);
    expect(controlKeys('steer', 'keyboard', bindings, t)).toEqual(['A', 'D']);
    expect(controlKeys('stroke', 'gamepad', bindings, t)).toEqual(['B', 'LT', 'RT']);
  });

  it('follows a rebind', () => {
    const rebound: DeviceBindings = {
      keys: { ...DEFAULT_BINDINGS, jump: { kind: 'key', code: 'KeyJ' } },
      pad: { ...DEFAULT_PAD_BINDINGS, jump: { kind: 'gamepad-button', code: 'Button3' } },
    };
    expect(controlKeys('jump', 'keyboard', rebound, t)).toEqual(['J']);
    expect(controlKeys('roll', 'gamepad', rebound, t)).toEqual(['Y']);
  });

  it('says nothing for what a device cannot do', () => {
    expect(controlKeys('fullscreen', 'gamepad', bindings, t)).toEqual([]);
    expect(controlKeys('sprint', 'touch', bindings, t)).toEqual([]);
  });
});
