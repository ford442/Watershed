/**
 * leagueDevice.ts — is this device in the league, and as whom? (#660 C)
 *
 * League play is opt-in: with nothing stored the page sends the service nothing. Joining makes a
 * random key (32 bytes; the service keeps only its hash) and a name, and that is the whole
 * identity: no account, nothing derived from the device. Leaving asks the service to erase
 * everything under the key. It takes effect on the device at once; the erasure is asked for again
 * on later visits until the service has answered (docs/reference/LEAGUE_PRIVACY.md).
 */
import { storeGet, storeRemove, storeSet } from '../persistence/store';
import { leagueName } from '../runRecord/leagueContract';
import { leagueCall, type LeagueResult } from './leagueApi';

const KEY = 'watershed.league';

interface LeagueDevice {
  v: 1;
  key: string;
  name: string;
  /** Left; the service has not confirmed the erasure yet. */
  leaving?: true;
}

// run-state: session — the page's subscribers; the device itself is in the store
const listeners = new Set<() => void>();
// run-state: cache — the stored text and what it parsed to, so a read is a stable snapshot
let parsed: { text: string | null; device: LeagueDevice | null } = { text: null, device: null };

function read(): LeagueDevice | null {
  const text = storeGet(KEY);
  if (text === parsed.text) return parsed.device;
  let device: LeagueDevice | null = null;
  try {
    const raw = JSON.parse(text ?? 'null') as Partial<LeagueDevice> | null;
    if (raw?.v === 1 && typeof raw.key === 'string' && typeof raw.name === 'string') device = raw as LeagueDevice;
  } catch {
    // Not ours to read: as good as never joined.
  }
  parsed = { text, device };
  return device;
}

function write(device: LeagueDevice | null): void {
  if (device) storeSet(KEY, JSON.stringify(device));
  else storeRemove(KEY);
  for (const listener of [...listeners]) listener();
}

/** The joined device, or null: not in the league (or on the way out). */
export function getLeagueDevice(): { readonly key: string; readonly name: string } | null {
  const device = read();
  return device && !device.leaving ? device : null;
}

export function subscribeLeagueDevice(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

/** Join as `rawName`, or change the name when joined already. */
export async function joinLeague(rawName: string): Promise<LeagueResult<{ name: string }>> {
  const name = leagueName(rawName);
  if (name === null) return { ok: false, error: 'bad_name' };
  // A device on its way out finishes leaving first: its old key is about to be erased.
  if (read()?.leaving && !(await finishLeaving())) return { ok: false, error: 'offline' };
  const key = getLeagueDevice()?.key ?? newKey();
  const reply = await leagueCall<{ name: string }>('POST', '/v1/devices', { key, body: JSON.stringify({ name }) });
  if (reply.ok) write({ v: 1, key, name: reply.value.name });
  return reply;
}

/** Out of the league on this device, from now; the erasure is still to be asked for (leaveLeague.ts). */
export function startLeaving(): void {
  const device = read();
  if (device) write({ ...device, leaving: true });
}

/** Ask for an erasure the service has not confirmed. True when there is none left to ask for. */
export async function finishLeaving(): Promise<boolean> {
  const device = read();
  if (!device?.leaving) return true;
  const reply = await leagueCall('DELETE', '/v1/devices/me', { key: device.key });
  const gone = reply.ok || reply.error === 'unknown_device';
  if (gone && read()?.key === device.key) write(null);
  return gone;
}

/** Waiting for the service to confirm an erasure (Options says so). */
export function isLeavingLeague(): boolean {
  return read()?.leaving === true;
}
