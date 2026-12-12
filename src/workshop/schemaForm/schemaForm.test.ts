/**
 * The schema-driven segment form (#611 B): its fields come from
 * level.schema.json, its writes touch one path, its errors land on the field.
 */
import { describe, expect, it } from 'vitest';
import schemaJson from '../../formats/level.schema.json';
import { schema as compiledSchema, validate } from '../../formats/level.validate';
import { createBlankRiver } from '../workshopTemplates';
import { GROUP_SEEDS, SKIPPED_FIELDS, deriveSegmentGroups, loadSegmentGroups, seedGroup, type JsonSchemaNode } from './segmentFields';
import { readSegmentValue, setSegmentValue } from './segmentPatch';
import { segmentFieldErrors } from './schemaErrors';
import type { LevelData } from '../../systems/map/MapSystem.types';

const segmentSchema = (schemaJson as { properties: { segments: { items: JsonSchemaNode } } }).properties.segments.items;
const groups = deriveSegmentGroups(segmentSchema);
const field = (key: string) => groups.flatMap((g) => g.fields).find((f) => f.key === key);
const validatorModule = { validate, schema: compiledSchema } as Parameters<typeof segmentFieldErrors>[0];

describe('segment form fields from the schema', () => {
  it('covers every segment property: a field, a group, or a skip with a reason', () => {
    const covered = new Set([...groups.flatMap((g) => g.fields.map((f) => f.path[0])), ...groups.map((g) => g.id)]);
    for (const name of Object.keys(segmentSchema.properties ?? {})) {
      expect(covered.has(name) || name in SKIPPED_FIELDS, name).toBe(true);
    }
    expect(groups.map((g) => g.id)).toEqual(['', 'portage', 'gameplay', 'vortex', 'decorations', 'physics', 'safeZone', 'effects']);
  });

  it('reads ranges, defaults, enums and required-ness off the schema', () => {
    expect(field('difficulty')).toMatchObject({ control: 'range', min: 0, max: 1, step: 0.01, required: true });
    expect(field('meanderStrength')).toMatchObject({ control: 'range', min: 0, max: 3, default: 1.2, required: false });
    expect(field('type')).toMatchObject({ control: 'enum', default: 'normal' });
    expect(field('type')?.options).toContain('waterfall');
    expect(field('journeyComplete')).toMatchObject({ control: 'boolean' });
    expect(field('name')).toMatchObject({ control: 'text', maxLength: 50 });
    expect(field('gameplay.surface')?.options).toEqual(['moss', 'rock', 'wood', 'concrete', 'water']);
    // A count, or authored placements: the form edits the count.
    expect(field('decorations.rocks')).toMatchObject({ control: 'number', step: 1 });
    expect(field('safeZone.yMin')).toMatchObject({ required: true });
  });

  it('loads the same form from the precompiled validator chunk (its schema export)', async () => {
    const loaded = await loadSegmentGroups();
    const strip = (gs: typeof groups) => gs.map((g) => ({ id: g.id, fields: g.fields.map(({ description: _d, ...f }) => f) }));
    expect(strip(loaded)).toEqual(strip(groups));
  });

  it('seeds a group that requires children with values the validator accepts', () => {
    const vortex = groups.find((g) => g.id === 'vortex');
    const safeZone = groups.find((g) => g.id === 'safeZone');
    const portage = groups.find((g) => g.id === 'portage');
    expect(seedGroup(vortex!)).toEqual(GROUP_SEEDS['vortex']);
    expect(portage?.required).toEqual(['startT', 'endT', 'seconds']);
    let level = createBlankRiver();
    level = setSegmentValue(level, 1, ['vortex'], seedGroup(vortex!));
    level = setSegmentValue(level, 1, ['safeZone'], seedGroup(safeZone!));
    level = setSegmentValue(level, 2, ['portage'], seedGroup(portage!));
    expect(validate(level)).toBe(true);
  });
});

describe('segment patch', () => {
  it('writes one path and keeps everything else as authored', () => {
    const level = createBlankRiver();
    const next = setSegmentValue(level, 2, ['physics', 'friction'], 0.4);
    expect(next.segments[2]?.physics).toEqual({ friction: 0.4 });
    expect(next.segments[1]).toBe(level.segments[1]);
    expect(next.world).toBe(level.world);
    expect(setSegmentValue(next, 2, ['physics', 'friction'], 0.4)).toBe(next);
  });

  it('removes a field and the object it leaves empty; width supersedes the legacy waterWidth', () => {
    let level = setSegmentValue(createBlankRiver(), 0, ['physics', 'friction'], 0.4);
    level = setSegmentValue(level, 0, ['physics', 'friction'], undefined);
    expect('physics' in (level.segments[0] ?? {})).toBe(false);
    level = { ...level, segments: [{ ...level.segments[0]!, waterWidth: 30 }, ...level.segments.slice(1)] };
    level = setSegmentValue(level, 0, ['width'], 50);
    expect(readSegmentValue(level.segments[0]!, ['width'])).toBe(50);
    expect('waterWidth' in level.segments[0]!).toBe(false);
  });
});

describe('field errors', () => {
  it('puts the validator’s message on the field that holds the bad value', () => {
    let level: LevelData = setSegmentValue(createBlankRiver(), 3, ['difficulty'], 2);
    level = setSegmentValue(level, 1, ['safeZone'], { yMin: -5 });
    const errors = segmentFieldErrors(validatorModule, level);
    expect(errors.get(3)?.get('difficulty')).toMatch(/<= 1/);
    expect(errors.get(1)?.get('safeZone.yMax')).toMatch(/required/);
    expect(errors.get(0)).toBeUndefined();
    expect(segmentFieldErrors(validatorModule, createBlankRiver()).size).toBe(0);
  });
});
