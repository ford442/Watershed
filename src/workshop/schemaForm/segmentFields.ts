/**
 * segmentFields.ts — the segment inspector's form, read off level.schema.json
 * (#611 B). Nothing here names a segment field: every control, range, step,
 * default and enum comes from `segments.items` in the schema, so a field the
 * schema gains shows up in the Workshop with no inspector change.
 *
 * Shape of the result: one `FieldGroup` for the segment's own scalars, then
 * one per object-valued property (gameplay, vortex, decorations, …) holding
 * its scalar children. What a form cannot edit is skipped (`SKIPPED_FIELDS`,
 * with why), and so is anything deeper than one object level: it rides along
 * untouched in the level (segmentPatch.ts writes one path at a time).
 *
 * The schema arrives with its precompiled validator (`loadSegmentGroups`, a
 * lazy chunk): the generator exports the schema it compiled, annotations
 * stripped, so the form and its field errors cost one fetch and no copy.
 */

/** The bit of JSON Schema the form reads. */
export interface JsonSchemaNode {
  type?: string | string[];
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  default?: unknown;
  description?: string;
  maxLength?: number;
  oneOf?: JsonSchemaNode[];
  anyOf?: JsonSchemaNode[];
  items?: JsonSchemaNode;
}

export type FieldControl = 'range' | 'number' | 'boolean' | 'enum' | 'text';

export interface FieldSpec {
  /** Path under the segment: `['physics', 'friction']`. */
  path: readonly string[];
  /** The dotted path (`physics.friction`): the field's id, undo-coalesce and error key. */
  key: string;
  label: string;
  description?: string;
  control: FieldControl;
  min?: number;
  max?: number;
  step?: number;
  default?: unknown;
  options?: readonly string[];
  maxLength?: number;
  /** Required by its parent: no "reset to default". */
  required: boolean;
}

export interface FieldGroup {
  /** '' for the segment's own scalars, else the property name (`physics`). */
  id: string;
  title: string;
  description?: string;
  fields: FieldSpec[];
  /**
   * The object's required children. A group with any is added whole (`seedGroup`):
   * writing one child into a missing object would leave it invalid.
   */
  required: readonly string[];
}

/** Segment properties the form leaves alone, and why (pinned by segmentFields.test.ts). */
export const SKIPPED_FIELDS: Readonly<Record<string, string>> = {
  index: 'order belongs to the timeline (drag / move), which renumbers every reference',
  launchShelf: 'a set-piece’s rock reference and trigger box, placed in the campaign JSON',
  obstacles: 'fixed logs across the channel, placed in the level JSON',
  waterWidth: 'legacy alias of width (normalized at load)',
  treeDensity: 'legacy alias of decorations.trees',
  rockDensity: 'legacy alias of decorations.rocks',
};

/**
 * Starting values for a group whose schema requires children with no default.
 * The schema says what must be there, not what a playable value is: these are
 * the numbers the shipped maps author (hydro's stilling basin, meander's safe zone).
 */
export const GROUP_SEEDS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  safeZone: { yMin: -20, yMax: 20 },
  vortex: { radius: 11, eyeRadius: 2.4, pullStrength: 54, spinStrength: 2.4, downwardForce: 11 },
  // The delta's Washout Fork carry (#624): most of the segment, 40 s on the bank.
  portage: { startT: 0.15, endT: 0.85, seconds: 40 },
};

const TITLES: Readonly<Record<string, string>> = {
  '': 'Segment',
  gameplay: 'Gameplay profile',
  portage: 'Portage (raft carry)',
};

/** `meanderStrength` → `Meander strength`. */
export function humanize(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const isType = (node: JsonSchemaNode, type: string): boolean =>
  Array.isArray(node.type) ? node.type.includes(type) : node.type === type;

/** A number or integer branch of a `oneOf` / `anyOf` (decorations.rocks: a count, or placements). */
function numberBranch(node: JsonSchemaNode): JsonSchemaNode | null {
  for (const branch of [...(node.oneOf ?? []), ...(node.anyOf ?? [])]) {
    if (isType(branch, 'number') || isType(branch, 'integer')) return branch;
  }
  return null;
}

function stepFor(min: number | undefined, max: number | undefined, integer: boolean): number {
  if (integer) return 1;
  if (min === undefined || max === undefined) return 0.1;
  const span = max - min;
  if (span <= 1) return 0.01;
  if (span <= 10) return 0.1;
  return 1;
}

/** One scalar property as a field, or null when no control fits it. */
export function fieldFromSchema(path: readonly string[], node: JsonSchemaNode, required: boolean): FieldSpec | null {
  const name = path[path.length - 1] ?? '';
  const base = {
    path,
    key: path.join('.'),
    label: humanize(name),
    ...(node.description ? { description: node.description } : {}),
    ...(node.default !== undefined ? { default: node.default } : {}),
    required,
  };
  if (Array.isArray(node.enum) && node.enum.every((v) => typeof v === 'string')) {
    return { ...base, control: 'enum', options: node.enum as string[] };
  }
  if (isType(node, 'boolean')) return { ...base, control: 'boolean' };
  if (isType(node, 'string')) {
    return { ...base, control: 'text', ...(node.maxLength !== undefined ? { maxLength: node.maxLength } : {}) };
  }
  const num = isType(node, 'number') || isType(node, 'integer') ? node : numberBranch(node);
  if (!num) return null;
  const integer = isType(num, 'integer') || (path[0] === 'decorations' && path.length === 2);
  const { minimum: min, maximum: max } = num;
  const bounded = min !== undefined && max !== undefined;
  return {
    ...base,
    control: bounded && max - min <= 10 && !integer ? 'range' : 'number',
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    step: stepFor(min, max, integer),
  };
}

const isScalar = (node: JsonSchemaNode): boolean =>
  !isType(node, 'object') && !isType(node, 'array') && !(node.properties && !node.type);

/** The segment form's groups, from the level schema's `segments.items`. */
export function deriveSegmentGroups(segmentSchema: JsonSchemaNode): FieldGroup[] {
  const props = segmentSchema.properties ?? {};
  const requiredTop = new Set(segmentSchema.required ?? []);
  const own: FieldGroup = { id: '', title: TITLES[''] ?? 'Segment', fields: [], required: [] };
  const groups: FieldGroup[] = [own];
  for (const [name, node] of Object.entries(props)) {
    if (name in SKIPPED_FIELDS) continue;
    if (isType(node, 'object') && node.properties) {
      const required = new Set(node.required ?? []);
      const fields: FieldSpec[] = [];
      for (const [child, childNode] of Object.entries(node.properties)) {
        if (!isScalar(childNode) && !numberBranch(childNode)) continue;
        const field = fieldFromSchema([name, child], childNode, required.has(child));
        if (field) fields.push(field);
      }
      if (fields.length === 0) continue;
      groups.push({
        id: name,
        title: TITLES[name] ?? humanize(name),
        ...(node.description ? { description: node.description } : {}),
        fields,
        required: [...required],
      });
      continue;
    }
    const field = fieldFromSchema([name], node, requiredTop.has(name));
    if (field) own.fields.push(field);
  }
  return groups;
}

/** The value a group is added with: its required children, from the schema default or the seed table. */
export function seedGroup(group: FieldGroup): Record<string, unknown> {
  const seed: Record<string, unknown> = {};
  for (const name of group.required) {
    const field = group.fields.find((f) => f.path[1] === name);
    const value = field?.default ?? GROUP_SEEDS[group.id]?.[name] ?? field?.min ?? 0;
    seed[name] = value;
  }
  return seed;
}

/** The lazily-loaded validator module: the form's shape and its errors come from one chunk. */
export type LevelValidateModule = typeof import('../../formats/level.validate');

// run-state: cache — the precompiled validator module, imported once per page
let validatorModule: Promise<LevelValidateModule> | null = null;

/** The level schema's precompiled validator (a lazy chunk the Workshop shares with the loader's checks). */
export function loadLevelValidate(): Promise<LevelValidateModule> {
  validatorModule ??= import('../../formats/level.validate');
  return validatorModule;
}

// run-state: cache — the schema's groups, derived once per page (a pure function of a bundled file)
let groups: Promise<FieldGroup[]> | null = null;

/** The segment form, once the validator's chunk is in (it carries the schema it was compiled from). */
export function loadSegmentGroups(): Promise<FieldGroup[]> {
  groups ??= loadLevelValidate().then((mod) => {
    const root = mod.schema as { properties: { segments: { items: JsonSchemaNode } } };
    return deriveSegmentGroups(root.properties.segments.items);
  });
  return groups;
}
