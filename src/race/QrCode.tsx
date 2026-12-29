/**
 * QrCode — a race link as a QR code, for a friend in the same room with a phone (#671). Black on
 * white whatever the theme: that is what cameras read.
 */
import { useMemo } from 'react';
import { encode } from 'uqr';

/** The quiet zone a reader needs, in modules. */
const BORDER = 4;

/** One path of unit squares: an element per module would be thousands. */
function qrPath(text: string): { path: string; size: number } | null {
  try {
    const { data, size } = encode(text, { ecc: 'L', border: BORDER });
    const path = data.map((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')).join('')).join('');
    return { path, size };
  } catch {
    return null; // longer than the largest code holds: the link itself is there to copy
  }
}

export function QrCode({ text, label }: { text: string; label: string }) {
  const code = useMemo(() => qrPath(text), [text]);
  if (!code) return null;
  return (
    <svg className="race-qr" viewBox={`0 0 ${code.size} ${code.size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={code.size} height={code.size} fill="#fff" />
      <path d={code.path} fill="#000" />
    </svg>
  );
}
