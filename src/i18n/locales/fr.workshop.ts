/**
 * French strings for the River Workshop's placement bar. Its own section, as
 * `fr.photo.ts` is; `fr.ts` spreads it.
 *
 * needs-review: machine-translated first draft.
 */

export const frWorkshop = {
  "workshop.place.bar": "Placement",
  "workshop.place.viewport": "Vue de la rivière. Choisissez un élément placé, puis déplacez-le avec les flèches.",
  "workshop.place.mode.group": "Mode du gizmo",
  "workshop.place.mode.translate": "Déplacer",
  "workshop.place.mode.rotate": "Pivoter",
  "workshop.place.mode.scale": "Redimensionner",
  "workshop.place.mode.translate.title": "Déplacer sur le terrain (G)",
  "workshop.place.mode.rotate.title": "Pivoter par pas de 15° (R)",
  "workshop.place.mode.scale.title": "Redimensionner dans les limites du format (S)",
  "workshop.place.kind.prop": "Objet",
  "workshop.place.kind.hazard": "Danger",
  "workshop.place.kind.checkpoint": "Point de contrôle",
  "workshop.place.kind.spawn": "Départ",
  "workshop.place.kind.respawn": "Réapparition",
  "workshop.place.item": "{kind} {n}",
  "workshop.place.items": "Placé sur ce tronçon",
  "workshop.place.none": "Rien n’est placé sur ce tronçon.",
  "workshop.place.add.prop": "Ajouter un objet",
  "workshop.place.add.checkpoint": "Ajouter un point de contrôle",
  "workshop.place.delete": "Supprimer",
  "workshop.place.delete.title": "Retirer l’élément sélectionné (Suppr)",
  "workshop.place.cannot.numericRocks": "Ce tronçon utilise un nombre procédural de rochers ; mettez-le à 0 pour placer des objets à la main.",
  "workshop.place.cannot.rocksFull": "Ce tronçon a déjà le maximum d’objets que le format permet (30).",
  "workshop.place.cannot.checkpointsFull": "La rivière a déjà le maximum de points de contrôle que le format permet (10).",
  "workshop.place.hint": "G déplacer · R pivoter · S redimensionner · flèches pour ajuster (Maj : gros pas) · Suppr retire · Échap relâche",
  "workshop.place.readout": "{kind} {n} : {along} m le long, {across} m en travers, {amount}",
  "workshop.place.readout.scale": "échelle {value}",
  "workshop.place.readout.radius": "rayon {value} m",
  "workshop.place.readout.turn": "tourné de {value}°",
  "workshop.place.readout.respawn": "réapparition au tronçon {segment}",
  "workshop.place.dragging": "Placement…",
} as const;
