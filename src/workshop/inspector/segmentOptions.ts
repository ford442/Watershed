// Segment type options
export const SEGMENT_TYPES = [
  { value: 'normal', label: 'Normal', description: 'Standard flowing river' },
  { value: 'waterfall', label: 'Waterfall', description: 'Vertical drop with particles' },
  { value: 'pond', label: 'Pond', description: 'Wide, calm water' },
  { value: 'splash', label: 'Splash Pool', description: 'Transition after waterfall' },
  { value: 'rapids', label: 'Rapids', description: 'Fast, turbulent water' },
];

// Biome options
export const BIOME_TYPES = [
  { value: 'canyonSummer', label: 'Canyon Summer' },
  { value: 'canyonAutumn', label: 'Canyon Autumn' },
  { value: 'slotCanyon', label: 'Slot Canyon' },
  { value: 'glacialMelt', label: 'Glacial Melt' },
  { value: 'glacier', label: 'Glacier' },
  { value: 'cavern', label: 'Ice Cavern' },
  { value: 'lumberFlume', label: 'Lumber Flume' },
  { value: 'hydroDam', label: 'Hydro-Dam' },
  { value: 'delta', label: 'Delta' },
  // alpineSpring / midnightMist are palette-only clones
  // (PALETTE_ONLY_BIOMES) — not offered until they get their own walls.
];

// Decoration types with limits
export const DECORATION_TYPES: Array<{ key: string; label: string; max: number; category: 'vegetation' | 'fauna' | 'effects' }> = [
  { key: 'trees', label: 'Trees', max: 50, category: 'vegetation' },
  { key: 'grass', label: 'Grass', max: 100, category: 'vegetation' },
  { key: 'rocks', label: 'Rocks', max: 30, category: 'vegetation' },
  { key: 'wildflowers', label: 'Wildflowers', max: 50, category: 'vegetation' },
  { key: 'ferns', label: 'Ferns', max: 40, category: 'vegetation' },
  { key: 'mushrooms', label: 'Mushrooms', max: 30, category: 'vegetation' },
  { key: 'reeds', label: 'Reeds', max: 40, category: 'vegetation' },
  { key: 'driftwood', label: 'Driftwood', max: 30, category: 'vegetation' },
  { key: 'pebbles', label: 'Pebbles', max: 60, category: 'vegetation' },
  { key: 'pinecones', label: 'Pinecones', max: 40, category: 'vegetation' },
  { key: 'fireflies', label: 'Fireflies', max: 20, category: 'fauna' },
  { key: 'birds', label: 'Birds', max: 15, category: 'fauna' },
  { key: 'fish', label: 'Fish', max: 20, category: 'fauna' },
  { key: 'dragonflies', label: 'Dragonflies', max: 15, category: 'fauna' },
  { key: 'fallingLeaves', label: 'Falling Leaves', max: 30, category: 'effects' },
  { key: 'floatingLeaves', label: 'Floating Leaves', max: 20, category: 'effects' },
  { key: 'mist', label: 'Mist', max: 15, category: 'effects' },
  { key: 'waterLilies', label: 'Water Lilies', max: 20, category: 'effects' },
  { key: 'sunShafts', label: 'Sun Shafts', max: 10, category: 'effects' },
  { key: 'rapids', label: 'Rapids', max: 20, category: 'effects' },
];
