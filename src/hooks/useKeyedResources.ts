/**
 * One GPU resource per key, kept for the component's life. A quality change that
 * returns to a key it has seen gets the same object back, so nothing is compiled
 * again (#668 B); all of them are disposed on unmount, or when `owner` changes.
 */
import { useEffect, useMemo } from 'react';

interface Disposable {
  dispose(): void;
}

/**
 * The resource for `key`, built by `create` the first time the key is seen.
 * `key === null` asks for nothing and keeps what is already built. `key` alone
 * names the resource: a new `create` for a key already built is not called.
 */
export function useKeyedResources<T extends Disposable>(owner: unknown, key: string, create: () => T): T;
export function useKeyedResources<T extends Disposable>(
  owner: unknown,
  key: string | null,
  create: () => T,
): T | null;
export function useKeyedResources<T extends Disposable>(
  owner: unknown,
  key: string | null,
  create: () => T,
): T | null {
  const cache = useMemo(() => ({ owner, built: new Map<string, T>() }), [owner]);
  useEffect(
    () => () => {
      for (const resource of cache.built.values()) resource.dispose();
      cache.built.clear();
    },
    [cache],
  );
  return useMemo(() => {
    if (key === null) return null;
    let resource = cache.built.get(key);
    if (!resource) {
      resource = create();
      cache.built.set(key, resource);
    }
    return resource;
  }, [cache, key, create]);
}
