/**
 * sdp.ts — a data-channel session description, down to what a link has to carry (#671).
 *
 * A browser's SDP for one data channel is ~700 characters of which a few matter: the ICE
 * credentials, the DTLS fingerprint, the roles and the addresses. `packSdp` keeps those;
 * `unpackSdp` writes a whole description back around them.
 *
 * What comes back in is a stranger's text from a link, so nothing of it is pasted into the SDP
 * unchecked: every field has its own character set and length, an address is an address, and a line
 * break cannot get in. The browser still parses the result as it would any peer's.
 */

export type SdpSetup = 'actpass' | 'active' | 'passive';
const SETUPS: readonly SdpSetup[] = ['actpass', 'active', 'passive'];
const CANDIDATE_TYPES = ['host', 'srflx', 'prflx', 'relay'] as const;

/** `[address, port, priority, type]`, UDP; a reflexive one's own base address is left out. */
export type PackedCandidate = [address: string, port: number, priority: number, type: string];

export interface PackedSdp {
  /** ICE username fragment and password. */
  u: string;
  p: string;
  /** The certificate's SHA-256, 64 hex digits. */
  f: string;
  s: SdpSetup;
  c: PackedCandidate[];
}

/** Interfaces × families × reflexive: more than this is not a machine a friend can reach by the rest either. */
export const MAX_CANDIDATES = 12;

const lineValue = (sdp: string, prefix: string): string | null => {
  const line = sdp.split(/\r?\n/).find((it) => it.startsWith(prefix));
  return line === undefined ? null : line.slice(prefix.length).trim();
};

const isIceText = (v: unknown, min: number): v is string =>
  typeof v === 'string' && v.length >= min && v.length <= 256 && /^[A-Za-z0-9+/=_-]+$/.test(v);
const isPort = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) < 65536;
/** IPv4, IPv6, or the `<uuid>.local` name a browser gives an address it hides. */
const isAddress = (v: unknown): v is string =>
  typeof v === 'string' &&
  (/^\d{1,3}(\.\d{1,3}){3}$/.test(v) || (/^[0-9a-fA-F:.]{2,45}$/.test(v) && v.includes(':')) || /^[0-9a-fA-F-]{36}\.local$/.test(v));

function parseCandidate(line: string): PackedCandidate | null {
  // candidate:<foundation> <component> <transport> <priority> <address> <port> typ <type> …
  const [, component, transport, priority, address, port, , type] = line.split(/\s+/);
  if (component !== '1' || transport?.toLowerCase() !== 'udp') return null;
  const packed: unknown[] = [address, Number(port), Number(priority), type];
  return isPackedCandidate(packed) ? packed : null;
}

function isPackedCandidate(v: unknown): v is PackedCandidate {
  if (!Array.isArray(v) || v.length !== 4) return false;
  const [address, port, priority, type] = v as unknown[];
  return (
    isAddress(address) &&
    isPort(port) &&
    Number.isInteger(priority) &&
    (priority as number) > 0 &&
    (priority as number) < 2 ** 32 &&
    (CANDIDATE_TYPES as readonly unknown[]).includes(type)
  );
}

export function isPackedSdp(v: unknown): v is PackedSdp {
  if (!v || typeof v !== 'object') return false;
  const { u, p, f, s, c } = v as Record<string, unknown>;
  return (
    isIceText(u, 4) &&
    isIceText(p, 22) &&
    typeof f === 'string' &&
    /^[0-9a-f]{64}$/.test(f) &&
    (SETUPS as readonly unknown[]).includes(s) &&
    Array.isArray(c) &&
    c.length <= MAX_CANDIDATES &&
    c.every(isPackedCandidate)
  );
}

/** The parts of a gathered local description a friend's browser needs. Throws on one that has none. */
export function packSdp(sdp: string): PackedSdp {
  const fingerprint = lineValue(sdp, 'a=fingerprint:sha-256 ');
  const packed = {
    u: lineValue(sdp, 'a=ice-ufrag:'),
    p: lineValue(sdp, 'a=ice-pwd:'),
    f: fingerprint?.replace(/:/g, '').toLowerCase(),
    s: lineValue(sdp, 'a=setup:'),
    c: sdp
      .split(/\r?\n/)
      .filter((line) => line.startsWith('a=candidate:'))
      .map((line) => parseCandidate(line.slice(2)))
      .filter((it): it is PackedCandidate => it !== null)
      .slice(0, MAX_CANDIDATES),
  };
  if (!isPackedSdp(packed)) throw new Error('This browser described the connection in a way the race room does not know.');
  return packed;
}

/** The candidates as a browser writes them (`RTCIceCandidateInit.candidate`). */
export const candidateLines = (candidates: readonly PackedCandidate[]): string[] =>
  candidates.map(([address, port, priority, type], i) => {
    // A reflexive candidate must name a base; which one is no business of the other side's.
    const base = type === 'host' ? '' : ' raddr 0.0.0.0 rport 9';
    return `candidate:${i + 1} 1 udp ${priority} ${address} ${port} typ ${type}${base}`;
  });

/** A whole session description around `packed` (checked: `isPackedSdp`): one data channel, everything else as browsers write it. */
export function unpackSdp({ u, p, f, s, c }: PackedSdp): string {
  return (
    [
      'v=0',
      'o=- 1 2 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      'a=group:BUNDLE 0',
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'c=IN IP4 0.0.0.0',
      ...candidateLines(c).map((line) => `a=${line}`),
      'a=end-of-candidates',
      `a=ice-ufrag:${u}`,
      `a=ice-pwd:${p}`,
      `a=fingerprint:sha-256 ${f.toUpperCase().match(/../g)!.join(':')}`,
      `a=setup:${s}`,
      'a=mid:0',
      'a=sctp-port:5000',
      'a=max-message-size:262144',
    ].join('\r\n') + '\r\n'
  );
}
