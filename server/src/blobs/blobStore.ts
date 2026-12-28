/**
 * blobStore.ts — where the `.wsrun`, `.wsghost` and river files live (#660 B).
 *
 * Two homes behind one interface: a directory (a single box, tests, CI) and a private Supabase
 * Storage bucket. Neither is reachable by a player: a ghost or a river is read through the
 * service, and a `.wsrun` — a player's every input — is never served at all.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { LeagueConfig } from '../config.ts';

export interface BlobStore {
  put(path: string, text: string): Promise<void>;
  /** The blob's text, or null when there is none. */
  get(path: string): Promise<string | null>;
  /** Remove blobs; one that is already gone is not an error. */
  remove(paths: readonly string[]): Promise<void>;
}

/** Paths are the service's own (`runs/<uuid>.wsrun`): anything else is a bug worth stopping at. */
const PATH_RE = /^[a-z]+\/[0-9a-zA-Z-]+\.[a-z]+$/;
function checked(path: string): string {
  if (!PATH_RE.test(path)) throw new Error(`not a blob path: ${path}`);
  return path;
}

export class FileBlobStore implements BlobStore {
  private readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }

  async put(path: string, text: string): Promise<void> {
    const file = join(this.dir, checked(path));
    await mkdir(dirname(file), { recursive: true });
    // Whole or not at all: a crash mid-write must not leave half a record under the real name.
    const part = `${file}.${randomUUID()}.part`;
    await writeFile(part, text, 'utf8');
    await rename(part, file);
  }

  async get(path: string): Promise<string | null> {
    try {
      return await readFile(join(this.dir, checked(path)), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async remove(paths: readonly string[]): Promise<void> {
    await Promise.all(paths.map((path) => rm(join(this.dir, checked(path)), { force: true })));
  }
}

const REMOVE_BATCH = 100;

/** Supabase Storage's REST API, with the project's secret key; the bucket must be private. */
export class SupabaseBlobStore implements BlobStore {
  private readonly base: string;
  private readonly bucket: string;
  private readonly headers: Record<string, string>;
  private readonly fetch: typeof fetch;

  constructor(options: { url: string; key: string; bucket: string }, fetchImpl: typeof fetch = fetch) {
    this.base = `${options.url}/storage/v1/object`;
    this.bucket = options.bucket;
    this.headers = { authorization: `Bearer ${options.key}`, apikey: options.key };
    this.fetch = fetchImpl;
  }

  async put(path: string, text: string): Promise<void> {
    const response = await this.fetch(`${this.base}/${this.bucket}/${checked(path)}`, {
      method: 'POST',
      headers: { ...this.headers, 'content-type': 'application/json', 'x-upsert': 'true' },
      body: text,
    });
    await this.expectOk(response, 'store');
  }

  async get(path: string): Promise<string | null> {
    const response = await this.fetch(`${this.base}/authenticated/${this.bucket}/${checked(path)}`, { headers: this.headers });
    if (response.ok) return response.text();
    // A missing object is a 404, or a 400 whose body says 404, depending on the Storage version.
    const body = await response.text();
    if (response.status === 404 || (response.status === 400 && /"statusCode":\s*"404"|not_found/i.test(body))) return null;
    throw new Error(`blob storage: read failed (HTTP ${response.status})`);
  }

  async remove(paths: readonly string[]): Promise<void> {
    for (let i = 0; i < paths.length; i += REMOVE_BATCH) {
      const response = await this.fetch(`${this.base}/${this.bucket}`, {
        method: 'DELETE',
        headers: { ...this.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ prefixes: paths.slice(i, i + REMOVE_BATCH).map(checked) }),
      });
      await this.expectOk(response, 'remove');
    }
  }

  private async expectOk(response: Response, what: string): Promise<void> {
    if (response.ok) return;
    await response.body?.cancel();
    throw new Error(`blob storage: ${what} failed (HTTP ${response.status})`);
  }
}

export function openBlobStore(config: LeagueConfig['blobs']): BlobStore {
  return config.kind === 'file' ? new FileBlobStore(config.dir) : new SupabaseBlobStore(config);
}
