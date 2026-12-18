/**
 * English for the River Workshop's placement bar (Workshop chunk): the gizmo's
 * modes, the list of what can be placed on the selected segment, and the words
 * a keyboard or screen-reader user gets in place of the 3D handles. Not in the
 * entry: Workshop.tsx imports this part and registers it (`registerEnglish`)
 * at module load.
 */
export const workshop = {
  'workshop.place.bar': 'Placement',
  'workshop.place.viewport': 'River viewport. Pick a placed item, then move it with the arrow keys.',
  'workshop.place.mode.group': 'Gizmo mode',
  'workshop.place.mode.translate': 'Move',
  'workshop.place.mode.rotate': 'Rotate',
  'workshop.place.mode.scale': 'Scale',
  'workshop.place.mode.translate.title': 'Move along the terrain (G)',
  'workshop.place.mode.rotate.title': 'Rotate in 15° steps (R)',
  'workshop.place.mode.scale.title': 'Scale within the format’s limits (S)',
  'workshop.place.kind.prop': 'Prop',
  'workshop.place.kind.hazard': 'Hazard',
  'workshop.place.kind.checkpoint': 'Checkpoint',
  'workshop.place.kind.spawn': 'Start',
  'workshop.place.kind.respawn': 'Respawn',
  'workshop.place.item': '{kind} {n}',
  'workshop.place.items': 'Placed on this segment',
  'workshop.place.none': 'Nothing placed on this segment.',
  'workshop.place.add.prop': 'Add prop',
  'workshop.place.add.checkpoint': 'Add checkpoint',
  'workshop.place.delete': 'Delete',
  'workshop.place.delete.title': 'Remove the selected item (Delete)',
  'workshop.place.cannot.numericRocks': 'This segment uses a procedural rock count; set its rocks to 0 to place props by hand.',
  'workshop.place.cannot.rocksFull': 'This segment has the most props the format allows (30).',
  'workshop.place.cannot.checkpointsFull': 'The river has the most checkpoints the format allows (10).',
  'workshop.place.hint': 'G move · R rotate · S scale · arrows nudge (Shift: coarse) · Delete removes · Esc lets go',
  'workshop.place.readout': '{kind} {n}: {along} m along, {across} m across, {amount}',
  'workshop.place.readout.scale': 'scale {value}',
  'workshop.place.readout.radius': 'radius {value} m',
  'workshop.place.readout.turn': 'turned {value}°',
  'workshop.place.readout.respawn': 'respawn at segment {segment}',
  'workshop.place.dragging': 'Placing…',
} as const;
