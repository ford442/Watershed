/**
 * SchemaSegmentForm.tsx — the segment inspector as level.schema.json describes
 * it (#611 B). Groups and fields come from `deriveSegmentGroups`; each control
 * writes one path through `onChange` (a value, or `undefined` to fall back to
 * the default), and shows the precompiled validator's message for that path.
 *
 * Every control has a programmatic label; optional fields have a reset
 * button; a group whose schema requires children is added and removed whole.
 */
import React, { useEffect, useId, useState } from 'react';
import { LEGACY_BIOME_ALIASES } from '../../configs/biomes';
import type { LevelSegment } from '../../systems/map/MapSystem.types';
import { humanize, seedGroup, type FieldGroup, type FieldSpec } from './segmentFields';
import { readSegmentValue } from './segmentPatch';

export interface SchemaSegmentFormProps {
  segment: LevelSegment;
  groups: readonly FieldGroup[];
  /** The validator's messages for this segment, by field key. */
  errors?: ReadonlyMap<string, string> | undefined;
  onChange: (path: readonly string[], value: unknown) => void;
  /** Extra content at the top of a group, by group id (the decorations group's prop packs). */
  extras?: Readonly<Partial<Record<string, React.ReactNode>>>;
}

/** Enum values the loader still accepts but the form does not offer (unless already authored). */
const LEGACY_OPTIONS: ReadonlySet<string> = new Set(Object.keys(LEGACY_BIOME_ALIASES));

const show = (v: unknown): string => (v === undefined ? '' : typeof v === 'number' ? String(Math.round(v * 1000) / 1000) : String(v));

interface ControlProps {
  field: FieldSpec;
  id: string;
  value: unknown;
  describedBy: string | undefined;
  invalid: boolean;
  set: (value: unknown) => void;
}

function NumberControl({ field, id, value, describedBy, invalid, set }: ControlProps) {
  const current = typeof value === 'number' ? value : Array.isArray(value) ? value.length : undefined;
  const [text, setText] = useState(show(current));
  useEffect(() => setText(show(current)), [current]);
  return (
    <input
      id={id}
      type="number"
      inputMode="decimal"
      className="ws-field-input"
      value={text}
      min={field.min}
      max={field.max}
      step={field.step}
      placeholder={field.default !== undefined ? show(field.default) : field.required ? '' : 'default'}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      onChange={(e) => {
        setText(e.target.value);
        if (e.target.value.trim() === '') {
          if (!field.required) set(undefined);
          return;
        }
        const n = Number(e.target.value);
        if (Number.isFinite(n)) set(n);
      }}
      onBlur={() => setText(show(current))}
    />
  );
}

function RangeControl({ field, id, value, describedBy, invalid, set }: ControlProps) {
  const hasDefault = typeof field.default === 'number';
  const fallback = hasDefault ? (field.default as number) : (field.min ?? 0);
  const current = typeof value === 'number' ? value : fallback;
  // Unset with no schema default: the runtime decides; the thumb parks at the minimum, the text says so.
  const shown = value === undefined && !hasDefault ? 'not set' : show(current);
  return (
    <span className="ws-field-range">
      <input
        id={id}
        type="range"
        min={field.min}
        max={field.max}
        step={field.step}
        value={current}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        aria-valuetext={value === undefined ? (hasDefault ? `${show(current)} (default)` : 'not set') : show(current)}
        onChange={(e) => set(Number(e.target.value))}
      />
      <output htmlFor={id} className={value === undefined ? 'ws-field-output is-default' : 'ws-field-output'}>
        {shown}
      </output>
    </span>
  );
}

function BooleanControl({ field, id, value, describedBy, invalid, set }: ControlProps) {
  const checked = typeof value === 'boolean' ? value : field.default === true;
  return (
    <input
      id={id}
      type="checkbox"
      className="ws-field-check"
      checked={checked}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      onChange={(e) => set(e.target.checked)}
    />
  );
}

function EnumControl({ field, id, value, describedBy, invalid, set }: ControlProps) {
  const current = typeof value === 'string' ? value : '';
  const options = (field.options ?? []).filter((o) => !LEGACY_OPTIONS.has(o) || o === current);
  const unset = field.default !== undefined ? `Default (${humanize(String(field.default))})` : 'Not set';
  return (
    <select
      id={id}
      className="ws-field-input"
      value={current}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      onChange={(e) => set(e.target.value === '' ? undefined : e.target.value)}
    >
      {!field.required && <option value="">{unset}</option>}
      {options.map((o) => (
        <option key={o} value={o}>
          {humanize(o)}
        </option>
      ))}
    </select>
  );
}

function TextControl({ field, id, value, describedBy, invalid, set }: ControlProps) {
  return (
    <input
      id={id}
      type="text"
      className="ws-field-input"
      value={typeof value === 'string' ? value : ''}
      maxLength={field.maxLength}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      onChange={(e) => set(e.target.value === '' && !field.required ? undefined : e.target.value)}
    />
  );
}

const CONTROLS: Readonly<Record<FieldSpec['control'], React.FC<ControlProps>>> = {
  number: NumberControl,
  range: RangeControl,
  boolean: BooleanControl,
  enum: EnumControl,
  text: TextControl,
};

function FieldRow({
  field,
  baseId,
  value,
  error,
  onChange,
}: {
  field: FieldSpec;
  baseId: string;
  value: unknown;
  error: string | undefined;
  onChange: SchemaSegmentFormProps['onChange'];
}) {
  const id = `${baseId}-${field.key.replace(/\./g, '-')}`;
  const hintId = field.description ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  const Control = CONTROLS[field.control];
  return (
    <div className={error ? 'ws-field has-error' : 'ws-field'}>
      <label className="ws-field-label" htmlFor={id}>
        {field.label}
      </label>
      <div className="ws-field-control">
        <Control
          field={field}
          id={id}
          value={value}
          describedBy={describedBy}
          invalid={!!error}
          set={(v) => onChange(field.path, v)}
        />
        {!field.required && value !== undefined && (
          <button
            type="button"
            className="ws-field-reset"
            aria-label={`Reset ${field.label} to its default`}
            title="Reset to default"
            onClick={() => onChange(field.path, undefined)}
          >
            ↺
          </button>
        )}
      </div>
      {hintId && (
        <span id={hintId} className="ws-sr-only">
          {field.description}
        </span>
      )}
      {error && (
        <p id={errorId} className="ws-field-error">
          {field.label} {error}
        </p>
      )}
    </div>
  );
}

export function SchemaSegmentForm({ segment, groups, errors, onChange, extras }: SchemaSegmentFormProps) {
  const baseId = useId();
  return (
    <div className="ws-form">
      {errors?.get('') && (
        <p className="ws-field-error" role="status">
          Segment {errors.get('')}
        </p>
      )}
      {groups.map((group) => {
        const present = group.id === '' || readSegmentValue(segment, [group.id]) !== undefined;
        const whole = group.id !== '' && group.required.length > 0;
        const setCount = group.fields.filter((f) => readSegmentValue(segment, f.path) !== undefined).length;
        return (
          <details key={group.id || 'segment'} className="ws-form-group" open={group.id === '' || undefined}>
            <summary className="ws-form-group-title">
              {group.title}
              <span className="ws-form-group-count">{setCount > 0 ? ` · ${setCount} set` : ''}</span>
            </summary>
            {extras?.[group.id]}
            {whole && !present ? (
              <button type="button" className="ws-btn" onClick={() => onChange([group.id], seedGroup(group))}>
                Add {group.title.toLowerCase()}
              </button>
            ) : (
              <>
                {group.fields.map((field) => (
                  <FieldRow
                    key={field.key}
                    field={field}
                    baseId={baseId}
                    value={readSegmentValue(segment, field.path)}
                    error={errors?.get(field.key)}
                    onChange={onChange}
                  />
                ))}
                {whole && (
                  <button type="button" className="ws-btn ws-btn--quiet" onClick={() => onChange([group.id], undefined)}>
                    Remove {group.title.toLowerCase()}
                  </button>
                )}
              </>
            )}
          </details>
        );
      })}
    </div>
  );
}
