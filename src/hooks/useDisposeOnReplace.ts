import { useEffect } from 'react';

/**
 * Free a geometry / material / texture the component built itself, once it is replaced or the
 * component unmounts. R3F disposes what it created from JSX, never an object handed to it as a
 * prop, an `args` entry or a `<primitive>`: a segment's own `useMemo(() => new …Material())` stays
 * in the renderer's tables until its `dispose()`, and an expedition (#684) mounts segments for as
 * long as the player lasts.
 */
export function useDisposeOnReplace(resource: { dispose(): void } | null | undefined): void {
  useEffect(() => () => resource?.dispose(), [resource]);
}
