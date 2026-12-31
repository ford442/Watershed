// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useDisposeOnReplace } from './useDisposeOnReplace';

function Host({ resource }: { resource: { dispose(): void } | null }) {
  useDisposeOnReplace(resource);
  return null;
}

describe('useDisposeOnReplace', () => {
  it('disposes what was replaced, and the last one on unmount, once each', () => {
    const first = { dispose: vi.fn() };
    const second = { dispose: vi.fn() };
    const { rerender, unmount } = render(<Host resource={first} />);
    rerender(<Host resource={first} />);
    expect(first.dispose).not.toHaveBeenCalled();
    rerender(<Host resource={second} />);
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(second.dispose).not.toHaveBeenCalled();
    unmount();
    expect(second.dispose).toHaveBeenCalledTimes(1);
    expect(first.dispose).toHaveBeenCalledTimes(1);
  });
});
