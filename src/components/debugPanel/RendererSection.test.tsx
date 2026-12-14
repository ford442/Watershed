import React from 'react';
import { render, screen } from '@testing-library/react';
import { RendererSection } from './RendererSection';
import { getPerfMetrics, type PerfMetrics } from '../../debug/perfMetrics';

describe('RendererSection — live resources (#620 A.3)', () => {
  const metrics = (over: Partial<PerfMetrics>): PerfMetrics => ({ ...getPerfMetrics(), ...over });

  it('lists programs, textures, render targets and geometries', () => {
    render(
      <RendererSection
        metrics={metrics({ programs: 79, textures: 62, renderTargets: 22, geometries: 76 })}
        rendererPreference="auto"
      />,
    );
    const valueOf = (label: string) => screen.getByText(label).parentElement?.textContent ?? '';
    expect(valueOf('Programs')).toContain('79');
    expect(valueOf('Textures')).toContain('62');
    expect(valueOf('Render targets')).toContain('22');
    expect(valueOf('Geometries')).toContain('76');
  });

  it('says "not listed" where the renderer does not list programs', () => {
    render(<RendererSection metrics={metrics({ programs: null, renderTargets: null })} rendererPreference="auto" />);
    expect(screen.getAllByText('not listed')).toHaveLength(2);
  });
});
