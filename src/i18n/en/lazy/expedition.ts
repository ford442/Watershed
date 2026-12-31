/**
 * English for the expedition (src/ui/expedition/) (#684). Not in the entry: the panel, the HUD and
 * the results register this part (`expeditionStrings.ts`) when one of their chunks loads. es / fr
 * hold these keys too.
 */
export const expedition = {
  // --- ExpeditionPanel ---
  'expedition.title': 'Expedition',
  'expedition.blurb':
    'A river with no end. Every pool has two ways out, and you take the one you steer into. The run ends when your warmth or your time does.',
  'expedition.river': 'River',
  'expedition.river.hint': 'The same number is the same river, on any device.',
  'expedition.river.new': 'Another river',
  'expedition.day': '{hour} · {weather} · {temperature} °C',
  'expedition.best': 'Your deepest is {depth}, on river {seed}.',
  'expedition.best.none': 'You have not been out yet.',
  'expedition.best.here': 'Your deepest on this one is {depth}.',
  'expedition.launch': 'LAUNCH',
  'expedition.back': 'Back',

  // --- the HUD ---
  'expedition.region': 'Expedition',
  'expedition.depth': 'Depth {depth}',
  'expedition.hud.best': 'Best {depth}',
  'expedition.warmth': 'WARMTH',
  'expedition.warmth.ok': 'Warm',
  'expedition.warmth.warn': 'Chilled',
  'expedition.warmth.bad': 'Freezing',
  'expedition.time': 'TIME',
  'expedition.time.ok': 'In hand',
  'expedition.time.warn': 'Short',
  'expedition.time.bad': 'Nearly gone',
  'expedition.caches': { one: '{count} cache', other: '{count} caches' },
  'expedition.fork.in': 'Fork in {metres} m',

  // --- a channel ---
  'expedition.fork.region': 'The fork ahead',
  'expedition.fork.left': 'Left',
  'expedition.fork.right': 'Right',
  'expedition.fork.yours': 'You are on this side',
  'expedition.channel.steep': 'The drop',
  'expedition.channel.long': 'The long way',
  'expedition.channel.cold': 'The ice',
  'expedition.channel.rocky': 'The boulders',
  'expedition.channel.narrow': 'The narrows',
  'expedition.card.length': '{metres} m long',
  'expedition.card.drop': '{metres} m down',
  'expedition.card.water': 'Water: {state}',
  'expedition.card.cache': 'A cache on the bank',
  'expedition.hazard.logJam': 'Log jam',
  'expedition.hazard.iceBridge': 'Ice bridge',
  'expedition.hazard.damRelease': 'Dam release',
  'expedition.hazard.flashFlood': 'Flash flood',

  // --- a wipeout, and the end ---
  'expedition.wipeout.cache': 'Your cache paid for that one.',
  'expedition.wipeout.reserves': 'That cost you {warmth} warmth and {time} s.',
  'expedition.wipeout.left': '{warmth} warmth and {time} left.',
  'expedition.over.warmth': 'Your warmth ran out.',
  'expedition.over.time': 'Your time ran out.',
  'expedition.newBest': 'Your deepest yet',
  'expedition.was': 'Your deepest is {depth}.',
  'expedition.results.river': 'River {seed}',
  'expedition.results.length': '{km} km of river',
  'expedition.results.drop': '{metres} m down',
  'expedition.results.wipeouts': { one: '{count} wipeout', other: '{count} wipeouts' },
  'expedition.route': 'The route you took',
  'expedition.route.taken': 'Depth {depth}: {channel}',
  'expedition.route.other': 'Depth {depth}: {channel}, not {other}',
  'expedition.again': 'SAME RIVER',
  'expedition.new': 'NEW RIVER',
  'expedition.menu': 'MENU',
  'expedition.hint': 'Enter runs the same river again.',
} as const;
