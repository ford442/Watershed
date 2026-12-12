/**
 * English for the caption layer (CaptionLayer chunk) (#558 C.3). Not in the entry: the
 * layer is fetched only when the player turns captions on, and registers this
 * part (`registerEnglish`) at module load. es / fr hold these keys too.
 */
export const captions = {
  'caption.region': "Captions",
  'caption.left': "from the left",
  'caption.right': "from the right",
  'caption.splash': "Splash",
  'caption.waterCrash': "Crash into the water",
  'caption.raftTip': "Raft capsized",
  'caption.raftCapsizeCue': "Raft tipping over",
  'caption.raftReboard': "Back aboard the raft",
  'caption.portageOffer': "Portage ahead — Jump to carry the raft ({seconds} s)",
  'caption.portageStart': "Carrying the raft",
  'caption.portageEnd': "Raft back in the water",
  'caption.impact': "Impact",
  'caption.hardLanding': "Hard landing",
  'caption.boost': "Boost",
  'caption.damHorn': "Dam horn",
  'caption.hazardHit': "Hit — soaked and chilled",
  'caption.hazardHit.flashFlood': "Caught by the flood — soaked and chilled",
  'caption.hazardHit.iceBridge': "Hit by falling ice — soaked and chilled",
  'caption.hazardHit.logJam': "Struck by a log",
  'caption.logGroan': "Log jam groaning",
  'caption.iceCrack': "Ice cracking",
  'caption.stormThunder': "Thunder",
  'caption.logJam.telegraph': "Log jam breaking",
  'caption.logJam.active': "Logs coming down",
  'caption.iceBridge.telegraph': "Ice bridge cracking",
  'caption.iceBridge.active': "Ice bridge collapsing",
  'caption.damRelease.telegraph': "Dam release in {seconds} s",
  'caption.damRelease.active': "Dam release — surge front",
  'caption.flashFlood.telegraph': "Flash flood in {seconds} s",
  'caption.flashFlood.active': "Flash flood — surge front",
} as const;
