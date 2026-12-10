/**
 * directorText.ts — the Director panel's words, in the player's language.
 *
 * Director mode is a creator tool on its own page (`?director=`), like the River
 * Workshop, so its strings stay out of the typed catalogs (src/i18n/): those ride
 * the precache (es / fr are precached lazy chunks), and the precache budget does
 * not grow for a page most players never open. They live here instead, in the
 * Director chunk, keyed the same way and read with the player's current locale
 * (`getLocale`). The results screen's DIRECTOR button is in the catalogs
 * (`results.director*`). director.test.ts checks every locale has every key with
 * the same placeholders.
 *
 * needs-review: es / fr are machine-translated first drafts.
 */
import { useSyncExternalStore } from 'react';
import { getI18nVersion, getLocale, subscribeLocale } from '../i18n/i18n';
import type { LocaleId } from '../i18n/types';

const en = {
  title: "DIRECTOR",
  subtitle: "{map} · {duration}",
  loading: "Loading the run…",
  ghostError: "This ghost cannot be replayed.",
  unsupported: "WebCodecs unsupported: this browser cannot export video. You can still preview the cameras.",
  camera: "Camera",
  'mode.auto': "Auto (cuts)",
  'mode.chase': "Chase",
  'mode.drone': "Drone",
  'mode.water': "Water level",
  'mode.flyby': "Waterfall flyby",
  'mode.rail': "Camera rail",
  'mode.player': "First person",
  resolution: "Size",
  audio: "Sound",
  play: "PLAY",
  pause: "PAUSE",
  clock: "{time} / {duration}",
  rail: "Camera rail",
  railHint: "Pause, fly the camera (WASD, Q/E, drag to look), and add a keyframe at that moment.",
  freeCamera: "FREE CAMERA",
  addKeyframe: "ADD KEYFRAME",
  removeKeyframe: "Remove keyframe at {time}",
  clearRail: "CLEAR",
  railEmpty: "No keyframes yet.",
  export: "EXPORT MP4",
  restartExport: "RESTART & EXPORT",
  restartNote: "The preview has moved the run on; an export starts it again from the start.",
  exporting: "Exporting… {percent}",
  cancel: "CANCEL",
  cancelled: "Export cancelled. Restart the run to export again.",
  failed: "Export failed: {reason}",
  done: "{size} · {codec}",
  download: "DOWNLOAD MP4",
  loadGhost: "LOAD .WSGHOST",
  exit: "EXIT",
} as const;

export type DirectorTextKey = keyof typeof en;

const es: Record<DirectorTextKey, string> = {
  title: "DIRECTOR",
  subtitle: "{map} · {duration}",
  loading: "Cargando el recorrido…",
  ghostError: "Este fantasma no se puede repetir.",
  unsupported: "WebCodecs no disponible: este navegador no puede exportar vídeo. Aún puedes previsualizar las cámaras.",
  camera: "Cámara",
  'mode.auto': "Automática (cortes)",
  'mode.chase': "Persecución",
  'mode.drone': "Dron",
  'mode.water': "A ras del agua",
  'mode.flyby': "Pasada por la cascada",
  'mode.rail': "Raíl de cámara",
  'mode.player': "Primera persona",
  resolution: "Tamaño",
  audio: "Sonido",
  play: "REPRODUCIR",
  pause: "PAUSA",
  clock: "{time} / {duration}",
  rail: "Raíl de cámara",
  railHint: "Pausa, vuela con la cámara (WASD, Q/E, arrastra para mirar) y añade un fotograma clave en ese momento.",
  freeCamera: "CÁMARA LIBRE",
  addKeyframe: "AÑADIR CLAVE",
  removeKeyframe: "Quitar la clave de {time}",
  clearRail: "BORRAR",
  railEmpty: "Aún no hay claves.",
  export: "EXPORTAR MP4",
  restartExport: "REINICIAR Y EXPORTAR",
  restartNote: "La vista previa ha avanzado el recorrido; una exportación lo empieza de nuevo desde el principio.",
  exporting: "Exportando… {percent}",
  cancel: "CANCELAR",
  cancelled: "Exportación cancelada. Reinicia el recorrido para volver a exportar.",
  failed: "La exportación falló: {reason}",
  done: "{size} · {codec}",
  download: "DESCARGAR MP4",
  loadGhost: "CARGAR .WSGHOST",
  exit: "SALIR",
};

const fr: Record<DirectorTextKey, string> = {
  title: "RÉALISATEUR",
  subtitle: "{map} · {duration}",
  loading: "Chargement de la descente…",
  ghostError: "Ce fantôme ne peut pas être rejoué.",
  unsupported: "WebCodecs indisponible : ce navigateur ne peut pas exporter de vidéo. Vous pouvez tout de même prévisualiser les caméras.",
  camera: "Caméra",
  'mode.auto': "Automatique (coupes)",
  'mode.chase': "Poursuite",
  'mode.drone': "Drone",
  'mode.water': "Au ras de l'eau",
  'mode.flyby': "Survol de la cascade",
  'mode.rail': "Rail de caméra",
  'mode.player': "Première personne",
  resolution: "Taille",
  audio: "Son",
  play: "LECTURE",
  pause: "PAUSE",
  clock: "{time} / {duration}",
  rail: "Rail de caméra",
  railHint: "Mettez en pause, pilotez la caméra (WASD, Q/E, glisser pour regarder) et ajoutez une image clé à cet instant.",
  freeCamera: "CAMÉRA LIBRE",
  addKeyframe: "AJOUTER UNE CLÉ",
  removeKeyframe: "Supprimer la clé à {time}",
  clearRail: "EFFACER",
  railEmpty: "Aucune image clé pour l'instant.",
  export: "EXPORTER EN MP4",
  restartExport: "RELANCER ET EXPORTER",
  restartNote: "L'aperçu a fait avancer la descente ; une exportation la reprend depuis le début.",
  exporting: "Exportation… {percent}",
  cancel: "ANNULER",
  cancelled: "Exportation annulée. Relancez la descente pour exporter à nouveau.",
  failed: "L'exportation a échoué : {reason}",
  done: "{size} · {codec}",
  download: "TÉLÉCHARGER LE MP4",
  loadGhost: "CHARGER UN .WSGHOST",
  exit: "QUITTER",
};

export const DIRECTOR_TEXT: Record<LocaleId, Record<DirectorTextKey, string>> = { en, es, fr };

/** `key` in `locale`, `{name}` placeholders filled from `params`. */
export function directorText(
  locale: LocaleId,
  key: DirectorTextKey,
  params?: Readonly<Record<string, string>>,
): string {
  const template = DIRECTOR_TEXT[locale][key];
  return params ? template.replace(/\{(\w+)\}/g, (m, name: string) => params[name] ?? m) : template;
}

/** The panel's `t`: re-renders on a locale change, like useT. */
export function useDirectorText(): (key: DirectorTextKey, params?: Readonly<Record<string, string>>) => string {
  useSyncExternalStore(subscribeLocale, getI18nVersion, getI18nVersion);
  const locale = getLocale();
  return (key, params) => directorText(locale, key, params);
}
