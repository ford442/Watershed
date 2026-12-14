import { describe, expect, it, vi } from 'vitest';
import { fetchRiverVoiceWasm } from './riverVoiceWorklet';

const response = (bytes: Uint8Array, ok = true) =>
  ({ ok, status: ok ? 200 : 404, arrayBuffer: async () => bytes.buffer.slice(0) }) as Response;

describe('fetchRiverVoiceWasm', () => {
  it('returns the bytes when their sha256 matches the stamp', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const bytes = new Uint8Array([1, 2, 3]);
    // sha256(01 02 03)[:16]
    const sha = '039058c6f2c0cb49';
    const got = await fetchRiverVoiceWasm('x.wasm', sha, async () => response(bytes));
    expect(got && Array.from(new Uint8Array(got))).toEqual([1, 2, 3]);
  });

  it('resolves null on a hash mismatch or a failed fetch, never rejects', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    expect(await fetchRiverVoiceWasm('x.wasm', 'ffffffffffffffff', async () => response(new Uint8Array([1])))).toBeNull();
    expect(await fetchRiverVoiceWasm('x.wasm', 'ffffffffffffffff', async () => response(new Uint8Array(), false))).toBeNull();
    expect(
      await fetchRiverVoiceWasm('x.wasm', 'ffffffffffffffff', async () => {
        throw new Error('offline');
      }),
    ).toBeNull();
    expect(info).toHaveBeenCalledTimes(3);
  });
});
