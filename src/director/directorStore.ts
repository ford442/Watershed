/**
 * directorStore.ts — Director mode's settings and each ghost's camera rail,
 * kept on the device (`'watershed.director'`, a LazyStoreKey), plus the session's live state
 * for the panel (a small zustand store; nothing here is sim state).
 *
 * Rails are keyed by the ghost's payload hash: a ghost exported again, or
 * opened from another URL, finds its rail.
 */
import { create } from 'zustand';
import { storeGet, storeSet, type StoreKey } from '../systems/persistence/store';
import { normalizeRail } from './rail';
import {
  DIRECTOR_CAMERA_MODES,
  DIRECTOR_RESOLUTIONS,
  type DirectorCameraMode,
  type DirectorResolution,
  type RailKeyframe,
} from './directorTypes';

const DIRECTOR_KEY: StoreKey = 'watershed.director';

export interface DirectorSettings {
  mode: DirectorCameraMode;
  resolution: DirectorResolution;
  audio: boolean;
  /** Start an export as soon as the run is ready (set before a restart reload). */
  autoExport: boolean;
}

interface Persisted {
  settings: DirectorSettings;
  rails: Record<string, RailKeyframe[]>;
}

export const DEFAULT_DIRECTOR_SETTINGS: DirectorSettings = {
  mode: 'auto',
  resolution: '1080p',
  audio: true,
  autoExport: false,
};

function isMode(v: unknown): v is DirectorCameraMode {
  return typeof v === 'string' && (DIRECTOR_CAMERA_MODES as readonly string[]).includes(v);
}

function isResolution(v: unknown): v is DirectorResolution {
  return typeof v === 'string' && v in DIRECTOR_RESOLUTIONS;
}

function isTriple(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number');
}

function isKeyframe(v: unknown): v is RailKeyframe {
  const k = v as RailKeyframe | null;
  return !!k && typeof k.tMs === 'number' && typeof k.fov === 'number' && isTriple(k.position) && isTriple(k.target);
}

/** The saved state, validated field by field (storage is the player's to edit). */
export function parseDirectorState(raw: string | null): Persisted {
  const fallback: Persisted = { settings: { ...DEFAULT_DIRECTOR_SETTINGS }, rails: {} };
  if (!raw) return fallback;
  let parsed: Partial<Persisted> | null;
  try {
    parsed = JSON.parse(raw) as Partial<Persisted>;
  } catch {
    return fallback;
  }
  const s = (parsed?.settings ?? {}) as Partial<DirectorSettings>;
  const settings: DirectorSettings = {
    mode: isMode(s.mode) ? s.mode : DEFAULT_DIRECTOR_SETTINGS.mode,
    resolution: isResolution(s.resolution) ? s.resolution : DEFAULT_DIRECTOR_SETTINGS.resolution,
    audio: typeof s.audio === 'boolean' ? s.audio : DEFAULT_DIRECTOR_SETTINGS.audio,
    autoExport: s.autoExport === true,
  };
  const rails: Record<string, RailKeyframe[]> = {};
  if (parsed?.rails && typeof parsed.rails === 'object') {
    for (const [key, list] of Object.entries(parsed.rails)) {
      if (Array.isArray(list)) rails[key] = normalizeRail(list.filter(isKeyframe));
    }
  }
  return { settings, rails };
}

/** FNV-1a over the ghost payload: the rail's key. */
export function ghostKey(ghostData: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < ghostData.length; i += 1) {
    h ^= ghostData.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export type DirectorPhase = 'loading' | 'ready' | 'exporting' | 'done' | 'cancelled' | 'error';

export interface DirectorExportResult {
  url: string;
  bytes: number;
  frames: number;
  videoCodec: string;
  audioCodec: string | null;
  filename: string;
}

interface DirectorUiState {
  settings: DirectorSettings;
  rail: RailKeyframe[];
  /** The rail's storage key (the ghost's), null until the ghost has loaded. */
  railKey: string | null;
  phase: DirectorPhase;
  /** Export progress 0–1. */
  progress: number;
  /** Ghost time of the last frame stepped, ms. */
  frameMs: number;
  durationMs: number;
  /** The run has advanced past frame 0: an export must restart it. */
  advanced: boolean;
  freeCamera: boolean;
  result: DirectorExportResult | null;
  message: string | null;
  setSettings(patch: Partial<DirectorSettings>): void;
  setRail(rail: RailKeyframe[]): void;
}

function persist(settings: DirectorSettings, railKey: string | null, rail: RailKeyframe[]): void {
  const current = parseDirectorState(storeGet(DIRECTOR_KEY));
  const rails = { ...current.rails };
  if (railKey) {
    if (rail.length > 0) rails[railKey] = rail;
    else delete rails[railKey];
  }
  storeSet(DIRECTOR_KEY, JSON.stringify({ settings, rails }));
}

const initial = parseDirectorState(storeGet(DIRECTOR_KEY));

export const useDirectorStore = create<DirectorUiState>()((set, get) => ({
  settings: initial.settings,
  rail: [],
  railKey: null,
  phase: 'loading',
  progress: 0,
  frameMs: 0,
  durationMs: 0,
  advanced: false,
  freeCamera: false,
  result: null,
  message: null,
  setSettings(patch) {
    const settings = { ...get().settings, ...patch };
    set({ settings });
    persist(settings, get().railKey, get().rail);
  },
  setRail(rail) {
    const next = normalizeRail(rail);
    set({ rail: next });
    persist(get().settings, get().railKey, next);
  },
}));

/** Bind the store to the loaded ghost: its rail and its length. */
export function bindDirectorGhost(ghostData: string, durationMs: number): void {
  const railKey = ghostKey(ghostData);
  const saved = parseDirectorState(storeGet(DIRECTOR_KEY));
  useDirectorStore.setState({ railKey, rail: saved.rails[railKey] ?? [], durationMs });
}
