/**
 * runDigest.ts — a run's state, slot by slot, as hashes (#658 A).
 *
 * "Stepping run B leaves run A byte-identical" needs something to compare. This
 * walks every slot a run has made — plain values, typed arrays by their bytes,
 * maps and sets in order, zustand stores by their state, class instances by their
 * fields — and hashes each on its own, so a mismatch names the slot that moved.
 *
 * It reads fields and never calls into the state (a getter that resolved the
 * active run would make a slot, or read another run's); the SWE grid's cells are
 * the one exception. What is not a run's own bytes is
 * recorded by kind only: functions, DOM objects, and the shared WASM module, whose
 * heap every grid in the process lives in — a view over a run's own window of
 * that heap is a typed array like any other, and is hashed.
 *
 * Tests and the `?screenshot=1` harness (`getRunDigest`); nothing on the page's
 * frame path calls it.
 */
import { getRunStateNames, type Run } from './runScope';

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

interface WaterGrid {
  readonly h: Float32Array;
  readonly u: Float32Array;
  readonly w: Float32Array;
}

const isWaterGrid = (v: object): v is WaterGrid =>
  'h' in v && 'u' in v && 'w' in v && v.h instanceof Float32Array && v.u instanceof Float32Array && v.w instanceof Float32Array;

class Hasher {
  private h = FNV_OFFSET;
  private readonly seen = new Map<object, number>();
  private readonly f64 = new Float64Array(1);
  private readonly f64Bytes = new Uint8Array(this.f64.buffer);

  private byte(b: number): void {
    this.h = Math.imul(this.h ^ b, FNV_PRIME);
  }

  private bytes(data: Uint8Array): void {
    for (let i = 0; i < data.length; i += 1) this.byte(data[i]!);
  }

  private text(s: string): void {
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charCodeAt(i);
      this.byte(c & 0xff);
      this.byte(c >>> 8);
    }
    this.byte(0xff);
  }

  add(value: unknown): void {
    if (typeof value === 'number') {
      this.byte(1);
      this.f64[0] = value;
      this.bytes(this.f64Bytes);
      return;
    }
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
      this.text(`${typeof value}:${String(value)}`);
      return;
    }
    const known = this.seen.get(value);
    if (known !== undefined) {
      this.text(`ref:${known}`);
      return;
    }
    this.seen.set(value, this.seen.size);
    if (typeof value === 'function') {
      const store = value as unknown as { getState?: () => unknown };
      this.text('fn');
      if (typeof store.getState === 'function') this.add(store.getState());
      return;
    }
    if (ArrayBuffer.isView(value)) {
      this.text(value.constructor.name);
      this.bytes(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      return;
    }
    if (value instanceof Map) {
      this.text(`map:${value.size}`);
      for (const [k, v] of value) {
        this.add(k);
        this.add(v);
      }
      return;
    }
    if (value instanceof Set) {
      this.text(`set:${value.size}`);
      for (const v of value) this.add(v);
      return;
    }
    // The shared native module, and what the browser owns.
    if ('HEAPF32' in value || (typeof EventTarget !== 'undefined' && value instanceof EventTarget)) {
      this.text('shared');
      return;
    }
    // A live SWE grid hands its cells out through getters over the solver's memory.
    if (isWaterGrid(value)) {
      this.text('grid');
      for (const cells of [value.h, value.u, value.w]) this.bytes(new Uint8Array(cells.buffer, cells.byteOffset, cells.byteLength));
    }
    const fields = Object.entries(Object.getOwnPropertyDescriptors(value));
    this.text(`${value.constructor?.name ?? 'null'}:${fields.length}`);
    for (const [key, field] of fields) {
      this.text(key);
      if ('value' in field) this.add(field.value);
      else this.text('accessor');
    }
  }

  hex(): string {
    return (this.h >>> 0).toString(16).padStart(8, '0');
  }
}

/** One hash per slot the run has made, by slot name (a slot never read is absent). */
export function runDigest(run: Run): Record<string, string> {
  const names = getRunStateNames();
  const out: Record<string, string> = {};
  run.slots.forEach((value, i) => {
    if (value === undefined) return;
    const hasher = new Hasher();
    hasher.add(value);
    out[names[i] ?? String(i)] = hasher.hex();
  });
  return out;
}
