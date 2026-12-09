import { useEffect, useState } from 'react';
import { probeNativeStatus, type NativeStatus } from '../../sim/nativeOwner';
import { queryFlags } from '../../config/queryFlags';
import { useT } from '../../i18n/useT';

export type HudNativeStatus = NativeStatus & { dismissed?: boolean };

function isDebugQuery(): boolean {
  return queryFlags().debug;
}

/**
 * The session's one native module: the sim worker's READY handshake on a
 * WebGL boot, the main-thread load under ?simWorker=0, none on native WebGPU.
 * The HUD never instantiates a module just to learn that init works.
 */
export function useHudNativeStatus(): [HudNativeStatus, React.Dispatch<React.SetStateAction<HudNativeStatus>>] {
  const [native, setNative] = useState<HudNativeStatus>(() => ({
    status: 'loading',
  }));

  useEffect(() => {
    let cancelled = false;
    void probeNativeStatus().then((next) => {
      if (cancelled) return;
      if (next.status === 'failed') console.error('[Watershed WASM] native init failed', next.error);
      setNative(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return [native, setNative];
}

export function WasmInitBanner({ native, onDismiss }: { native: HudNativeStatus; onDismiss: () => void }) {
  const t = useT();
  // Raw native-init errors are for `?debug=1|true`; players get a short notice.
  const debugMode = isDebugQuery();
  if (native.status !== 'failed' || native.dismissed) return null;
  return (
    <div className="wasm-init-banner" role="status" data-testid="wasm-init-banner">
      <div className="wasm-init-banner__body">
        {debugMode ? (
          <>
            {/* Developer readout under ?debug=1: not translated (#566 out of scope). */}
            {/* eslint-disable no-restricted-syntax */}
            <strong>
              {native.mismatched
                ? 'Native WASM provenance mismatch — stale deploy'
                : native.timedOut
                  ? 'Native WASM init timed out'
                  : native.trapFunction
                    ? `Native WASM trapped in ${native.trapFunction}`
                    : native.exhausted
                      ? 'Native WASM heap exhausted'
                      : 'Native WASM failed to init'}
            </strong>
            {/* eslint-enable no-restricted-syntax */}
            <pre>{native.error}</pre>
          </>
        ) : (
          <span>{t('hud.compatMode')}</span>
        )}
      </div>
      <button
        type="button"
        className="wasm-init-banner__dismiss"
        onClick={() => onDismiss()}
      >
        {t('hud.dismiss')}
      </button>
    </div>
  );
}

export function NativeStatusRow({ native }: { native: HudNativeStatus }) {
  return (
    <div
      className="hud-native"
      data-testid="wasm-smoke-status"
    >
      {/* The native-module status row is a developer readout: not translated (#566 out of scope). */}
      {/* eslint-disable no-restricted-syntax */}
      {native.status === 'none' ? 'WASM OFF' : `WASM ${native.status.toUpperCase()}`}
      {native.status === 'ready' && (
        <span className="hud-native__detail">
          {native.where === 'worker' ? 'SIM WORKER' : 'MAIN'} ABI {native.abi}
        </span>
      )}
      {native.status === 'none' && <span className="hud-native__detail">WGSL</span>}
      {native.status === 'failed' && native.trapFunction && (
        <span className="ml-2 text-red-300/70">TRAP {native.trapFunction}</span>
      )}
      {/* eslint-enable no-restricted-syntax */}
    </div>
  );
}
