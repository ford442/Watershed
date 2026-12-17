/**
 * Spanish strings for the River Workshop's placement bar. Its own section, as
 * `es.photo.ts` is; `es.ts` spreads it.
 *
 * needs-review: machine-translated first draft.
 */

export const esWorkshop = {
  "workshop.place.bar": "Colocación",
  "workshop.place.viewport": "Vista del río. Elige un elemento colocado y muévelo con las flechas.",
  "workshop.place.mode.group": "Modo del gizmo",
  "workshop.place.mode.translate": "Mover",
  "workshop.place.mode.rotate": "Rotar",
  "workshop.place.mode.scale": "Escalar",
  "workshop.place.mode.translate.title": "Mover sobre el terreno (G)",
  "workshop.place.mode.rotate.title": "Rotar en pasos de 15° (R)",
  "workshop.place.mode.scale.title": "Escalar dentro de los límites del formato (S)",
  "workshop.place.kind.prop": "Objeto",
  "workshop.place.kind.hazard": "Peligro",
  "workshop.place.kind.checkpoint": "Punto de control",
  "workshop.place.kind.spawn": "Salida",
  "workshop.place.kind.respawn": "Reaparición",
  "workshop.place.item": "{kind} {n}",
  "workshop.place.items": "Colocado en este tramo",
  "workshop.place.none": "No hay nada colocado en este tramo.",
  "workshop.place.add.prop": "Añadir objeto",
  "workshop.place.add.checkpoint": "Añadir punto de control",
  "workshop.place.delete": "Eliminar",
  "workshop.place.delete.title": "Quitar el elemento seleccionado (Supr)",
  "workshop.place.cannot.numericRocks": "Este tramo usa un número procedural de rocas; ponlo a 0 para colocar objetos a mano.",
  "workshop.place.cannot.rocksFull": "Este tramo ya tiene el máximo de objetos que permite el formato (30).",
  "workshop.place.cannot.checkpointsFull": "El río ya tiene el máximo de puntos de control que permite el formato (10).",
  "workshop.place.hint": "G mover · R rotar · S escalar · flechas para ajustar (Shift: grueso) · Supr elimina · Esc suelta",
  "workshop.place.readout": "{kind} {n}: {along} m a lo largo, {across} m a lo ancho, {amount}",
  "workshop.place.readout.scale": "escala {value}",
  "workshop.place.readout.radius": "radio {value} m",
  "workshop.place.readout.turn": "girado {value}°",
  "workshop.place.readout.respawn": "reaparición en el tramo {segment}",
  "workshop.place.dragging": "Colocando…",
} as const;
