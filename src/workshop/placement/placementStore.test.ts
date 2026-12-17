import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type React from 'react';
import type { LevelData } from '../../systems/map/MapSystem.types';
import { resetWorkshopForTests, setWorkshopClockForTests, workshopStore } from '../workshopStore';
import { createBlankRiver } from '../workshopTemplates';
import { gizmoBusy, resetGizmoDragForTests, setGizmoDragging } from './dragState';
import { readPose, type PlaceableRef } from './placeables';
import { onPlacementKeyDown, onPlacementKeyUp } from './placementKeys';
import { segmentFrame, worldAt } from './segmentFrame';

const s = () => workshopStore.getState();
const past = () => workshopStore.temporal.getState().pastStates.length;
const PROP: PlaceableRef = { kind: 'prop', segmentIndex: 2, index: 0 };

function withProp(): LevelData {
  const level = createBlankRiver();
  level.segments[2] = {
    ...level.segments[2]!,
    decorations: { rocks: [{ localX: 1, localZ: 0, scale: 1, rotation: 0 }] },
  };
  return level;
}

function key(k: string, extra: Partial<React.KeyboardEvent> = {}): React.KeyboardEvent {
  return {
    key: k,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: { tagName: 'DIV' },
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
    ...extra,
  } as unknown as React.KeyboardEvent;
}

let clock = 0;
beforeEach(() => {
  clock = 0;
  setWorkshopClockForTests(() => clock);
  resetWorkshopForTests();
  resetGizmoDragForTests();
  s().loadLevel(withProp());
  s().selectSegment(2);
  s().selectPlaceable(PROP);
});
afterEach(() => setWorkshopClockForTests(null));

describe('gizmo commit', () => {
  it('one drag is one undo step, and undo puts the prop back', () => {
    const frame = segmentFrame(s().level!, 2)!;
    const before = readPose(s().level!, PROP)!;
    const steps = past();
    // The drag itself touches nothing: only its release writes.
    s().placePlaceable(PROP, { position: worldAt(frame, 0.3, -4) });
    expect(past()).toBe(steps + 1);
    expect(readPose(s().level!, PROP)!.position).not.toEqual(before.position);
    s().undo();
    expect(past()).toBe(steps);
    expect(readPose(s().level!, PROP)!.position).toEqual(before.position);
  });

  it('two drags are two steps, even close together', () => {
    const frame = segmentFrame(s().level!, 2)!;
    const steps = past();
    s().placePlaceable(PROP, { position: worldAt(frame, 0.3, -4) });
    clock += 10;
    s().placePlaceable(PROP, { position: worldAt(frame, 0.7, 4) });
    expect(past()).toBe(steps + 2);
  });

  it('a drag that went nowhere records no step', () => {
    const steps = past();
    s().placePlaceable(PROP, { position: readPose(s().level!, PROP)!.position });
    expect(past()).toBe(steps);
  });

  it('the gizmo holds a segment\'s placeable until another segment is picked', () => {
    s().selectSegment(2);
    expect(s().selectedPlaceable).toEqual(PROP);
    s().selectSegment(3);
    expect(s().selectedPlaceable).toBeNull();
  });

  it('undoing the add that made the selection lets go of it', () => {
    expect(s().addPlaceable('prop')).toBe(true);
    const added = s().selectedPlaceable!;
    expect(added).toEqual({ kind: 'prop', segmentIndex: 2, index: 1 });
    s().undo();
    expect(s().selectedPlaceable).toBeNull();
  });

  it('refuses an add the schema forbids, and records nothing', () => {
    s().selectSegment(0); // blank river: rocks is a procedural count
    const steps = past();
    expect(s().addPlaceable('prop')).toBe(false);
    expect(past()).toBe(steps);
  });

  it('delete removes the item in one step', () => {
    const steps = past();
    s().deleteSelectedPlaceable();
    expect(past()).toBe(steps + 1);
    expect(s().selectedPlaceable).toBeNull();
    expect(s().level!.segments[2]!.decorations!['rocks']).toBeUndefined();
  });

  it('is never an undo step to change mode or selection', () => {
    const steps = past();
    s().setGizmoMode('rotate');
    s().selectPlaceable(null);
    s().selectPlaceable(PROP);
    expect(past()).toBe(steps);
  });
});

describe('keyboard parity', () => {
  it('G / R / S pick the mode', () => {
    onPlacementKeyDown(key('r'));
    expect(s().gizmoMode).toBe('rotate');
    onPlacementKeyDown(key('S'));
    expect(s().gizmoMode).toBe('scale');
    onPlacementKeyDown(key('g'));
    expect(s().gizmoMode).toBe('translate');
  });

  it('a burst of arrow presses is one undo step; releasing the key closes it', () => {
    const steps = past();
    const x0 = readPose(s().level!, PROP)!.position[0];
    for (let i = 0; i < 4; i += 1) {
      clock += 100;
      onPlacementKeyDown(key('ArrowRight'));
    }
    expect(past()).toBe(steps + 1);
    expect(readPose(s().level!, PROP)!.position[0]).toBeCloseTo(x0 + 2, 1);
    onPlacementKeyUp(key('ArrowRight'));
    clock += 100;
    onPlacementKeyDown(key('ArrowRight'));
    expect(past()).toBe(steps + 2);
  });

  it('Shift is coarse, rotate steps 15°, scale steps 10 %', () => {
    const x0 = readPose(s().level!, PROP)!.position[0];
    onPlacementKeyDown(key('ArrowRight', { shiftKey: true }));
    expect(readPose(s().level!, PROP)!.position[0]).toBeCloseTo(x0 + 5, 0);
    onPlacementKeyUp(key('ArrowRight'));
    s().setGizmoMode('rotate');
    onPlacementKeyDown(key('ArrowRight'));
    expect(readPose(s().level!, PROP)!.rotationY).toBeCloseTo(Math.PI / 12, 3);
    onPlacementKeyUp(key('ArrowRight'));
    s().setGizmoMode('scale');
    onPlacementKeyDown(key('ArrowUp'));
    expect(readPose(s().level!, PROP)!.scale).toBeCloseTo(1.1, 2);
  });

  it('Delete removes and Escape lets go; chords and typing pass through', () => {
    onPlacementKeyDown(key('s', { ctrlKey: true }));
    expect(s().gizmoMode).toBe('translate');
    onPlacementKeyDown(key('r', { target: { tagName: 'INPUT' } as unknown as EventTarget }));
    expect(s().gizmoMode).toBe('translate');
    onPlacementKeyDown(key('Escape'));
    expect(s().selectedPlaceable).toBeNull();
    s().selectPlaceable(PROP);
    onPlacementKeyDown(key('Delete'));
    expect(s().level!.segments[2]!.decorations!['rocks']).toBeUndefined();
  });

  it('arrows with nothing selected do nothing', () => {
    s().selectPlaceable(null);
    const steps = past();
    onPlacementKeyDown(key('ArrowLeft'));
    expect(past()).toBe(steps);
  });
});

describe('gizmoBusy', () => {
  it('is busy through a drag and for a moment after, so its pointer-up is not a pick', () => {
    expect(gizmoBusy()).toBe(false);
    setGizmoDragging(true);
    expect(gizmoBusy()).toBe(true);
    setGizmoDragging(false);
    expect(gizmoBusy()).toBe(true);
    resetGizmoDragForTests();
    expect(gizmoBusy()).toBe(false);
  });
});
