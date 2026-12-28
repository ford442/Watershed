/**
 * Spanish strings for the Start menu's Your Rivers panel and the shared-river card. Its own
 * section, as `es.workshop.ts` is; `es.ts` spreads it.
 *
 * needs-review: machine-translated first draft.
 */

export const esUserRivers = {
  "menu.rivers": "Tus ríos",
  "menu.rivers.aria": "Tus ríos",
  "menu.rivers.edit": "Editar",
  "menu.rivers.editAria": "Editar {name} en el Taller de ríos",
  "menu.rivers.hint": "Un .wsriver es un río guardado desde el Taller de ríos. Suelta uno aquí para jugarlo.",
  "menu.rivers.length": {"one": "{km} km · {count} segmento", "many": "{km} km · {count} segmentos", "other": "{km} km · {count} segmentos"},
  "menu.rivers.verified": "Verificado: un novato termina en {time}",
  "menu.rivers.unverified": "Sin verificar",
  "menu.rivers.thumbAlt": "Imagen de {name}",
  "menu.rivers.load": "Cargar río…",
  "menu.rivers.meta": {"one": "{count} segmento · {hash}", "many": "{count} segmentos · {hash}", "other": "{count} segmentos · {hash}"},
  "menu.rivers.openWorkshop": "Abrir en el Taller",
  "menu.rivers.paste": "Pegar",
  "menu.rivers.pasteAria": "JSON del río",
  "menu.rivers.pastePlaceholder": "Pega un enlace de río o el JSON exportado desde el Taller de ríos",
  "menu.rivers.play": "Jugar",
  "menu.rivers.playPasted": "Jugar el río pegado",
  "menu.rivers.shared": "Compartido contigo: {name}",
  "menu.rivers.sharedAria": "Río compartido",
  "menu.rivers.sharedError": "No se pudo abrir el enlace del río compartido: {error}",
} as const;
