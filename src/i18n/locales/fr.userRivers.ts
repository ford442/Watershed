/**
 * French strings for the Start menu's Your Rivers panel and the shared-river card. Its own
 * section, as `fr.workshop.ts` is; `fr.ts` spreads it.
 *
 * needs-review: machine-translated first draft.
 */

export const frUserRivers = {
  "menu.rivers": "Vos rivières",
  "menu.rivers.aria": "Vos rivières",
  "menu.rivers.edit": "Modifier",
  "menu.rivers.editAria": "Modifier {name} dans l’Atelier des rivières",
  "menu.rivers.hint": "Un .wsriver est une rivière enregistrée depuis l’Atelier des rivières. Déposez-en une ici pour la jouer.",
  "menu.rivers.length": {"one": "{km} km · {count} segment", "many": "{km} km · {count} segments", "other": "{km} km · {count} segments"},
  "menu.rivers.verified": "Vérifiée : un novice termine en {time}",
  "menu.rivers.unverified": "Non vérifiée",
  "menu.rivers.thumbAlt": "Image de {name}",
  "menu.rivers.load": "Charger une rivière…",
  "menu.rivers.meta": {"one": "{count} segment · {hash}", "many": "{count} segments · {hash}", "other": "{count} segments · {hash}"},
  "menu.rivers.openWorkshop": "Ouvrir dans l’Atelier",
  "menu.rivers.paste": "Coller",
  "menu.rivers.pasteAria": "JSON de la rivière",
  "menu.rivers.pastePlaceholder": "Collez un lien de rivière, ou le JSON exporté depuis l’Atelier des rivières",
  "menu.rivers.play": "Jouer",
  "menu.rivers.playPasted": "Jouer la rivière collée",
  "menu.rivers.shared": "Partagée avec vous : {name}",
  "menu.rivers.sharedAria": "Rivière partagée",
  "menu.rivers.sharedError": "Impossible d’ouvrir le lien de la rivière partagée : {error}",
} as const;
