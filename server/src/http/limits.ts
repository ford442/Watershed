/**
 * limits.ts — how often one address may ask (#660 B).
 *
 * In memory and by address, so the address is never written down: a fixed window per caller, kept
 * under a hash salted at start and forgotten with the window. What a device may cost (submissions
 * an hour, CPU a day) is counted from its own rows instead (http/intake.ts).
 */
import { createHash, randomBytes } from 'node:crypto';

const SALT = randomBytes(16);
/** Callers remembered at once; past it the oldest window goes first. */
const MAX_CALLERS = 50_000;

/** What an IPv6 customer holds is a /64, not an address. */
function subnet(ip: string): string {
  if (!ip.includes(':') || ip.startsWith('::ffff:')) return ip;
  const [head = '', tail = ''] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = ip.includes('::') && tail ? tail.split(':') : [];
  const full = [...left, ...Array.from({ length: Math.max(0, 8 - left.length - right.length) }, () => '0'), ...right];
  return full.slice(0, 4).join(':');
}

export class WindowLimiter {
  private readonly max: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly callers = new Map<string, { start: number; count: number }>();

  constructor(max: number, windowMs: number, now: () => number) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Count one request from `ip`; 0 when it may pass, else the seconds to wait. */
  hit(ip: string): number {
    const now = this.now();
    const key = createHash('sha256').update(SALT).update(subnet(ip)).digest('base64');
    const seen = this.callers.get(key);
    if (!seen || now - seen.start >= this.windowMs) {
      this.callers.delete(key);
      if (this.callers.size >= MAX_CALLERS) this.callers.delete(this.callers.keys().next().value!);
      this.callers.set(key, { start: now, count: 1 });
      return 0;
    }
    seen.count += 1;
    return seen.count <= this.max ? 0 : Math.max(1, Math.ceil((seen.start + this.windowMs - now) / 1000));
  }
}
