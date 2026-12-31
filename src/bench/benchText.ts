/**
 * benchText.ts — the benchmark panel's words, in the player's language (#683 A).
 *
 * In the bench chunk and not the typed catalogs, as Director mode's are (directorText.ts): those
 * ride the precache. The Options button is in the catalogs (`settings.graphics.bench*`).
 *
 * needs-review: es / fr are machine-translated first drafts.
 */
import { useSyncExternalStore } from 'react';
import { getI18nVersion, getLocale, subscribeLocale } from '../i18n/i18n';
import type { LocaleId } from '../i18n/types';

const en = {
  title: 'Benchmark',
  running: '{done} of {total}: {pose}, {preset}',
  starting: 'Starting…',
  stop: 'Stop',
  resultTitle: 'Benchmark result',
  'preset.low': 'Low',
  'preset.medium': 'Medium',
  'preset.high': 'High',
  'preset.ultra': 'Ultra',
  'pose.waterfall': 'Waterfall',
  'pose.storm': 'Storm rain',
  'pose.slot': 'Slot canyon',
  'pose.delta': 'Delta water',
  'verdict.holds': '{preset} runs smoothly here. We recommend it.',
  'verdict.strained': 'We recommend {preset}. The game will lower its resolution at times to stay smooth.',
  'verdict.slow': 'We recommend {preset}, but this device may stay below 60 frames per second.',
  use: 'Use {preset}',
  inUse: '{preset} is your quality setting.',
  copy: 'Copy report',
  copied: 'Copied',
  again: 'Run again',
  leave: 'Back to menu',
  report: 'Report',
  private: 'The report stays on this device until you paste it somewhere.',
  'col.pose': 'Scene',
  'col.preset': 'Quality',
  'col.fps': 'FPS',
  'col.low': '1% low',
  'col.gpu': 'GPU ms',
  'col.scale': 'Resolution held',
  error: 'The benchmark could not finish.',
} as const;

export type BenchTextKey = keyof typeof en;

const es: Record<BenchTextKey, string> = {
  title: 'Prueba de rendimiento',
  running: '{done} de {total}: {pose}, {preset}',
  starting: 'Iniciando…',
  stop: 'Detener',
  resultTitle: 'Resultado de la prueba',
  'preset.low': 'Baja',
  'preset.medium': 'Media',
  'preset.high': 'Alta',
  'preset.ultra': 'Ultra',
  'pose.waterfall': 'Cascada',
  'pose.storm': 'Lluvia de tormenta',
  'pose.slot': 'Cañón estrecho',
  'pose.delta': 'Aguas del delta',
  'verdict.holds': 'La calidad {preset} funciona con fluidez aquí. Te la recomendamos.',
  'verdict.strained': 'Recomendamos la calidad {preset}. El juego bajará a veces la resolución para mantener la fluidez.',
  'verdict.slow': 'Recomendamos la calidad {preset}, pero este dispositivo puede quedarse por debajo de 60 fotogramas por segundo.',
  use: 'Usar {preset}',
  inUse: 'Tu ajuste de calidad es {preset}.',
  copy: 'Copiar informe',
  copied: 'Copiado',
  again: 'Repetir',
  leave: 'Volver al menú',
  report: 'Informe',
  private: 'El informe se queda en este dispositivo hasta que lo pegues en algún sitio.',
  'col.pose': 'Escena',
  'col.preset': 'Calidad',
  'col.fps': 'FPS',
  'col.low': '1 % más lento',
  'col.gpu': 'GPU ms',
  'col.scale': 'Resolución mantenida',
  error: 'La prueba no ha podido terminar.',
};

const fr: Record<BenchTextKey, string> = {
  title: 'Test de performances',
  running: '{done} sur {total} : {pose}, {preset}',
  starting: 'Démarrage…',
  stop: 'Arrêter',
  resultTitle: 'Résultat du test',
  'preset.low': 'Basse',
  'preset.medium': 'Moyenne',
  'preset.high': 'Haute',
  'preset.ultra': 'Ultra',
  'pose.waterfall': 'Cascade',
  'pose.storm': 'Pluie d’orage',
  'pose.slot': 'Canyon étroit',
  'pose.delta': 'Eaux du delta',
  'verdict.holds': 'La qualité {preset} est fluide ici. Nous la recommandons.',
  'verdict.strained': 'Nous recommandons la qualité {preset}. Le jeu baissera parfois sa résolution pour rester fluide.',
  'verdict.slow': 'Nous recommandons la qualité {preset}, mais cet appareil peut rester sous 60 images par seconde.',
  use: 'Utiliser {preset}',
  inUse: 'Votre réglage de qualité est {preset}.',
  copy: 'Copier le rapport',
  copied: 'Copié',
  again: 'Relancer',
  leave: 'Retour au menu',
  report: 'Rapport',
  private: 'Le rapport reste sur cet appareil jusqu’à ce que vous le colliez quelque part.',
  'col.pose': 'Scène',
  'col.preset': 'Qualité',
  'col.fps': 'IPS',
  'col.low': '1 % le plus lent',
  'col.gpu': 'GPU ms',
  'col.scale': 'Résolution tenue',
  error: 'Le test n’a pas pu se terminer.',
};

export const BENCH_TEXT: Record<LocaleId, Record<BenchTextKey, string>> = { en, es, fr };

export function benchText(locale: LocaleId, key: BenchTextKey, params: Readonly<Record<string, string | number>> = {}): string {
  return BENCH_TEXT[locale][key].replace(/\{(\w+)\}/g, (whole, name: string) => String(params[name] ?? whole));
}

/** The panel's `t`: re-renders on a locale change, like useT. */
export function useBenchText(): (key: BenchTextKey, params?: Readonly<Record<string, string | number>>) => string {
  useSyncExternalStore(subscribeLocale, getI18nVersion, getI18nVersion);
  const locale = getLocale();
  return (key, params) => benchText(locale, key, params);
}
