/**
 * The schema-driven inspector (#611 B): labelled controls from the schema,
 * one path per write, inline validator messages, whole groups, prop packs.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SegmentInspector } from './SegmentInspector';
import { createBlankRiver } from './workshopTemplates';
import { levelToEditorSegments } from './editorSegments';
import { setSegmentValue } from './schemaForm/segmentPatch';
import type { LevelData } from '../systems/map/MapSystem.types';
import { STORE_KEYS, resetStoreForTests, storeSet } from '../systems/persistence/store';
import { refreshCosmetics, resetCosmeticsForTests } from '../systems/journey/cosmeticsRuntime';
import { PROP_PACKS } from '../systems/journey/cosmetics';

function renderInspector(level: LevelData, onFieldChange = vi.fn()) {
  const row = levelToEditorSegments(level)[1] ?? null;
  render(
    <SegmentInspector level={level} segment={row} onChange={() => {}} onFieldChange={onFieldChange} onSelectSegment={() => {}} />,
  );
  return onFieldChange;
}

beforeEach(() => {
  localStorage.clear();
  resetStoreForTests();
  resetCosmeticsForTests();
});

describe('SegmentInspector (schema form)', () => {
  it('renders labelled controls from the schema and writes one path per edit', async () => {
    const onFieldChange = renderInspector(createBlankRiver());
    const difficulty = (await screen.findByLabelText('Difficulty')) as HTMLInputElement;
    expect(difficulty.type).toBe('range');
    fireEvent.change(difficulty, { target: { value: '0.6' } });
    expect(onFieldChange).toHaveBeenLastCalledWith(1, ['difficulty'], 0.6);

    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'rapids' } });
    expect(onFieldChange).toHaveBeenLastCalledWith(1, ['type'], 'rapids');
    fireEvent.click(screen.getByLabelText('Journey complete'));
    expect(onFieldChange).toHaveBeenLastCalledWith(1, ['journeyComplete'], true);
    fireEvent.change(screen.getByLabelText('Friction'), { target: { value: '0.3' } });
    expect(onFieldChange).toHaveBeenLastCalledWith(1, ['physics', 'friction'], 0.3);
    // Every optional field that is set can go back to its default.
    fireEvent.click(screen.getByRole('button', { name: 'Reset Meander strength to its default' }));
    expect(onFieldChange).toHaveBeenLastCalledWith(1, ['meanderStrength'], undefined);
  });

  it('adds a group that requires children whole, seeded valid', async () => {
    const onFieldChange = renderInspector(createBlankRiver());
    fireEvent.click(await screen.findByRole('button', { name: 'Add vortex' }));
    expect(onFieldChange).toHaveBeenLastCalledWith(1, ['vortex'], expect.objectContaining({ radius: 11, pullStrength: 54 }));
  });

  it('shows the validator’s message on the field, and marks it invalid', async () => {
    renderInspector(setSegmentValue(createBlankRiver(), 1, ['physics', 'friction'], 3));
    const friction = await screen.findByLabelText('Friction');
    await waitFor(() => expect(friction.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('Friction must be <= 1')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'This segment has validation errors' })).toBeTruthy();
  });

  it('offers prop packs: owned ones apply, the rest say what they cost', async () => {
    storeSet(STORE_KEYS.journey, JSON.stringify({ version: 1, balance: 0, lifetime: 12, unlocked: ['props.wetland'], equipped: {}, finishedMaps: [], daily: { lastDate: null, streak: 0 }, history: [] }));
    refreshCosmetics();
    const onFieldChange = renderInspector(createBlankRiver());
    const wetland = await screen.findByRole('button', { name: 'Apply the Wetland prop pack' });
    fireEvent.click(wetland);
    expect(onFieldChange).toHaveBeenLastCalledWith(1, ['decorations'], PROP_PACKS['props.wetland']);
    const locked = screen.getByRole('button', { name: /^Autumn grove: locked, 12 River Stones/ }) as HTMLButtonElement;
    expect(locked.disabled).toBe(true);
  });
});
