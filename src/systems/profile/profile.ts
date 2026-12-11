/**
 * profile.ts — `.wsprofile`: the player's saved data as one file (#578 D.1).
 *
 * Settings, the save (personal bests with their ghosts and splits, rival ghosts, campaign
 * progress), the run history, the player's own rivers and the River Stones ledger — everything
 * that lives in this browser's IndexedDB and that is worth carrying to another device. Not the
 * eroded bed (a cache of this device's runs), the renderer preference, the safe-graphics badge
 * or the debug toggles (they describe the machine, not the player).
 *
 *   { "wsprofile": 1, "encoding": "deflate-base64url", "createdAt", "summary": {…}, "data": "…" }
 *
 * `summary` is readable without inflating, so a picker can say what a file is. `data` is
 * `deflate(canonical JSON of ProfileContents)`.
 *
 * READING IS VALIDATING. Every section is checked with the validator its owner uses (the save's
 * shape guard, the level validator for each river, the history and ledger parsers, the settings
 * version) and a section that fails is dropped with a reason — the rest still import. A file
 * from a newer build is refused whole.
 *
 * WRITING NEEDS A PLAN, AND THE PLAN NEEDS A YES. `planProfileImport` says what an import would
 * replace, add and keep; `applyProfile` writes nothing unless it is handed `confirmed: true`.
 * This module is pure (no store): `profileStore.ts` reads and writes the device.
 */
import { decodePayload, encodePayload, ENVELOPE_ENCODING, isEnvelopeOf, type DecodeLimits } from '../share/payloadCodec';
import { isPersistencePayload } from '../persistence/persistenceShape';
import type { PersistencePayload, RunBest } from '../persistence/PersistenceSystem';
import { SETTINGS_VERSION } from '../settings/useSettingsStore';
import { migrateHistory, mergeHistory, emptyHistory, type HistoryFile } from '../history/runHistory';
import { loadLedger, type JourneyLedger } from '../journey/journeyLedger';
import { parseAndValidateUserLevel, type StoredUserLevel } from '../map/userLevelStore';

export const PROFILE_VERSION = 1;
export const PROFILE_FILE_EXTENSION = '.wsprofile';
const NOUN = 'profile';
export const PROFILE_MAX_FILE_CHARS = 48 * 1024 * 1024;
const LIMITS: DecodeLimits = { maxChars: PROFILE_MAX_FILE_CHARS, maxInflatedBytes: 64 * 1024 * 1024 };

/** The persisted settings envelope zustand writes (`{ state, version }`). */
export interface SettingsEnvelope {
  state: Record<string, unknown>;
  version: number;
}

export interface ProfileContents {
  save?: PersistencePayload;
  settings?: SettingsEnvelope;
  userLevels?: StoredUserLevel[];
  history?: HistoryFile;
  journey?: JourneyLedger;
}

export type ProfileSection = keyof ProfileContents;
export const PROFILE_SECTIONS: ReadonlyArray<ProfileSection> = ['save', 'settings', 'history', 'userLevels', 'journey'];

export interface ProfileSummary {
  /** Maps with a personal best. */
  pbs: number;
  /** Runs in the history. */
  runs: number;
  /** The player's own rivers. */
  rivers: number;
  /** Rival ghosts kept. */
  rivals: number;
  hasSettings: boolean;
  stones: number;
}

export function summarizeProfile(c: ProfileContents): ProfileSummary {
  return {
    pbs: Object.values(c.save?.runs ?? {}).filter((r) => r.bestTimeMs !== undefined).length,
    runs: Object.values(c.history?.maps ?? {}).reduce((n, list) => n + list.length, 0),
    rivers: c.userLevels?.length ?? 0,
    rivals: Object.keys(c.save?.rivals ?? {}).length,
    hasSettings: c.settings !== undefined,
    stones: c.journey?.balance ?? 0,
  };
}

// --- encode ---------------------------------------------------------------------

/** A `.wsprofile` as text. `now` is the epoch ms stamped on it (metadata only). */
export function encodeProfile(contents: ProfileContents, now: number): string {
  const { erosion: _erosion, ...save } = contents.save ?? ({} as PersistencePayload);
  const data: ProfileContents = { ...contents, ...(contents.save ? { save: save as PersistencePayload } : {}) };
  const envelope = {
    wsprofile: PROFILE_VERSION,
    encoding: ENVELOPE_ENCODING,
    createdAt: now,
    summary: summarizeProfile(data),
    data: encodePayload(data),
  };
  return `${JSON.stringify(envelope)}\n`;
}

// --- read -----------------------------------------------------------------------

export type ProfileProblemReason = 'invalid' | 'newer';
export interface ProfileProblem {
  section: ProfileSection;
  reason: ProfileProblemReason;
}

export class ProfileError extends Error {
  readonly code: 'malformed' | 'version';
  constructor(code: 'malformed' | 'version', message: string) {
    super(message);
    this.name = 'ProfileError';
    this.code = code;
  }
}

export interface ProfileRead {
  contents: ProfileContents;
  /** Sections the file carried that did not validate (they are left out of `contents`). */
  problems: ProfileProblem[];
  createdAt: number | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The text of a `.wsprofile` as validated contents. Throws `ProfileError` for a file that is not one. */
export function readProfile(text: string): ProfileRead {
  if (text.length > PROFILE_MAX_FILE_CHARS) throw new ProfileError('malformed', 'That file is far too large to be a profile.');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ProfileError('malformed', 'That is not a profile file (not JSON).');
  }
  if (!isEnvelopeOf(raw, 'wsprofile')) throw new ProfileError('malformed', 'That is not a profile file.');
  if (typeof raw['wsprofile'] !== 'number' || raw['wsprofile'] > PROFILE_VERSION) {
    throw new ProfileError('version', `That profile is from a newer game (version ${String(raw['wsprofile'])}); this one reads version ${PROFILE_VERSION} and older.`);
  }
  if (raw.encoding !== ENVELOPE_ENCODING || typeof raw.data !== 'string') {
    throw new ProfileError('malformed', 'That profile file is damaged (unknown encoding).');
  }
  let data: unknown;
  try {
    data = decodePayload(raw.data, NOUN, LIMITS);
  } catch (err) {
    throw new ProfileError('malformed', err instanceof Error ? err.message : 'That profile file is damaged.');
  }
  if (!isObj(data)) throw new ProfileError('malformed', 'That profile file is damaged (its contents are not a profile).');
  const createdAt = typeof raw['createdAt'] === 'number' ? raw['createdAt'] : null;
  return { ...validateContents(data), createdAt };
}

function validateContents(data: Record<string, unknown>): Omit<ProfileRead, 'createdAt'> {
  const contents: ProfileContents = {};
  const problems: ProfileProblem[] = [];
  const bad = (section: ProfileSection, reason: ProfileProblemReason = 'invalid') => problems.push({ section, reason });

  if (data['save'] !== undefined) {
    if (isObj(data['save']) && isPersistencePayload(data['save'])) {
      const { erosion: _e, ...save } = data['save'] as unknown as PersistencePayload;
      contents.save = save as PersistencePayload;
    } else bad('save');
  }

  const settings = data['settings'];
  if (settings !== undefined) {
    if (isObj(settings) && isObj(settings['state']) && typeof settings['version'] === 'number') {
      if (settings['version'] > SETTINGS_VERSION) bad('settings', 'newer');
      else contents.settings = { state: settings['state'], version: settings['version'] };
    } else bad('settings');
  }

  if (data['history'] !== undefined) {
    const parsed = migrateHistory(data['history']);
    if (parsed.ok) contents.history = parsed.file;
    else bad('history', parsed.reason === 'newer' ? 'newer' : 'invalid');
  }

  if (data['userLevels'] !== undefined) {
    if (Array.isArray(data['userLevels'])) {
      const rivers: StoredUserLevel[] = [];
      let dropped = 0;
      for (const item of data['userLevels']) {
        if (!isObj(item) || typeof item['id'] !== 'string' || item['id'].length === 0 || item['id'].length > 64) {
          dropped += 1;
          continue;
        }
        try {
          rivers.push({
            id: item['id'],
            savedAt: typeof item['savedAt'] === 'number' ? item['savedAt'] : 0,
            level: parseAndValidateUserLevel(item['level'], item['id']),
          });
        } catch {
          dropped += 1;
        }
      }
      contents.userLevels = rivers;
      if (dropped > 0 && rivers.length === 0) bad('userLevels');
    } else bad('userLevels');
  }

  if (data['journey'] !== undefined) {
    const loaded = loadLedger(JSON.stringify(data['journey']), [], '');
    if (loaded.migrated) bad('journey');
    else contents.journey = loaded.ledger;
  }

  return { contents, problems };
}

// --- plan and apply -------------------------------------------------------------

export type ImportMode = 'replace' | 'merge';

export interface ProfilePlan {
  mode: ImportMode;
  /** What a section of the file does to this device. */
  sections: Array<{
    section: ProfileSection;
    /** `replace`: this device's copy is overwritten. `add`: only what is missing is added. `keep`: untouched. */
    effect: 'replace' | 'add' | 'keep';
    /** Items the file would overwrite or add (pbs, runs, rivers…); 0 for whole-section ones. */
    count: number;
    /** What this device holds that the import would overwrite (`replace` only). */
    overwrites: boolean;
  }>;
  /** True when the plan changes nothing on this device. */
  noop: boolean;
}

const present = (c: ProfileContents, s: ProfileSection): boolean => c[s] !== undefined;

function hasLocal(local: ProfileContents, s: ProfileSection): boolean {
  switch (s) {
    case 'save':
      return Object.keys(local.save?.runs ?? {}).length > 0 || (local.save?.completedMaps ?? []).length > 0;
    case 'history':
      return Object.keys(local.history?.maps ?? {}).length > 0;
    case 'userLevels':
      return (local.userLevels ?? []).length > 0;
    case 'journey':
      return (local.journey?.lifetime ?? 0) > 0;
    case 'settings':
      return local.settings !== undefined;
  }
}

/** What importing `incoming` into `local` would do, section by section. */
export function planProfileImport(local: ProfileContents, incoming: ProfileContents, mode: ImportMode): ProfilePlan {
  const sections: ProfilePlan['sections'] = [];
  for (const section of PROFILE_SECTIONS) {
    if (!present(incoming, section)) continue;
    const counts = summarizeProfile({ [section]: incoming[section] } as ProfileContents);
    const count = section === 'save' ? counts.pbs : section === 'history' ? counts.runs : section === 'userLevels' ? counts.rivers : 0;
    if (mode === 'replace') {
      sections.push({ section, effect: 'replace', count, overwrites: hasLocal(local, section) });
    } else if (section === 'settings' || section === 'journey') {
      // A merge never touches a setting or the stones: they are one value, not a list to union.
      sections.push({ section, effect: 'keep', count: 0, overwrites: false });
    } else {
      sections.push({ section, effect: 'add', count, overwrites: false });
    }
  }
  return { mode, sections, noop: sections.every((s) => s.effect === 'keep') };
}

/** The better of two bests for one river: the faster time wins whole (ghost and splits with it). */
function betterRun(a: RunBest, b: RunBest): RunBest {
  const aTime = a.bestTimeMs ?? Infinity;
  const bTime = b.bestTimeMs ?? Infinity;
  const timed = bTime < aTime ? b : a;
  return {
    ...timed,
    bestScore: Math.max(a.bestScore, b.bestScore),
    bestAirTime: Math.max(a.bestAirTime, b.bestAirTime),
  };
}

/** `incoming`'s save merged into `local`'s: bests keep the faster, progress and rivals are unioned. */
export function mergeSave(local: PersistencePayload, incoming: PersistencePayload): PersistencePayload {
  const runs: Record<string, RunBest> = { ...local.runs };
  for (const [key, run] of Object.entries(incoming.runs)) runs[key] = runs[key] ? betterRun(runs[key], run) : run;
  const completed = [...new Set([...(local.completedMaps ?? []), ...(incoming.completedMaps ?? [])])];
  const rivals = { ...(incoming.rivals ?? {}), ...(local.rivals ?? {}) };
  return {
    ...local,
    runs,
    completedMaps: completed,
    ...(Object.keys(rivals).length > 0 ? { rivals } : {}),
  };
}

/** The contents the device would hold after the import. */
export function resultOfImport(local: ProfileContents, incoming: ProfileContents, mode: ImportMode): ProfileContents {
  const out: ProfileContents = { ...local };
  if (mode === 'replace') {
    for (const section of PROFILE_SECTIONS) {
      if (present(incoming, section)) (out as Record<string, unknown>)[section] = incoming[section];
    }
    // The eroded bed is this device's cache of its own runs: it stays.
    if (incoming.save && local.save?.erosion) out.save = { ...incoming.save, erosion: local.save.erosion };
    return out;
  }
  if (incoming.save) out.save = local.save ? mergeSave(local.save, incoming.save) : incoming.save;
  if (incoming.history) out.history = mergeHistory(local.history ?? emptyHistory(), incoming.history);
  if (incoming.userLevels) {
    const mine = local.userLevels ?? [];
    const have = new Set(mine.map((r) => r.id));
    out.userLevels = [...mine, ...incoming.userLevels.filter((r) => !have.has(r.id))];
  }
  return out;
}

/** Thrown by `applyProfile` when it is called without the player's yes. */
export class ProfileNotConfirmedError extends Error {
  constructor() {
    super('A profile import overwrites saved data and needs the player’s confirmation.');
    this.name = 'ProfileNotConfirmedError';
  }
}

/**
 * The contents to write for `incoming`, or a throw: nothing is returned (so nothing can be
 * written) unless the caller passes `confirmed: true`, which only the confirm button does.
 */
export function applyProfile(
  local: ProfileContents,
  incoming: ProfileContents,
  mode: ImportMode,
  confirmed: boolean,
): ProfileContents {
  if (confirmed !== true) throw new ProfileNotConfirmedError();
  return resultOfImport(local, incoming, mode);
}

/** `watershed-2026-12-11.wsprofile` */
export function profileFileName(now: number): string {
  return `watershed-${new Date(now).toISOString().slice(0, 10)}${PROFILE_FILE_EXTENSION}`;
}
