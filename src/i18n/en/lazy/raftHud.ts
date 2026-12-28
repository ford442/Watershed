/**
 * English for the raft's mode HUD (RaftModeHud chunk) (#624 C): the capsize warning, the swim's
 * breath and cold, the climb aboard and the portage. Not in the entry: the HUD is fetched only on
 * a raft run, and registers this part (`registerEnglish`) at module load. es / fr hold these keys too.
 */
export const raftHud = {
  'raftHud.region': "Boat status",
  'raftHud.capsizeWarning': "Capsizing — paddle to level",
  'raftHud.capsized': "Capsized",
  'raftHud.swimming': "In the water — swim to your boat",
  'raftHud.reboardHold': "Near your boat — hold Jump to climb aboard",
  'raftHud.reboardToggle': "Near your boat — press Jump to climb aboard",
  'raftHud.climbing': "Climbing aboard",
  'raftHud.breath': "Breath",
  'raftHud.cold': "Cold",
  'raftHud.portageOffer': "Portage ahead — press Jump to carry the boat ({seconds} s)",
  'raftHud.portage': "Carrying the boat",
  'raftHud.tipping': "Tipping — edge away from the push",
  'raftHud.rollSetup': "Upside down — get set to roll",
  'raftHud.rollNow': "Roll now — press Jump",
} as const;
