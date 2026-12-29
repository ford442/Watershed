/**
 * racePeer.ts — one RTCPeerConnection, two data channels (#671).
 *
 *   talk    reliable, ordered: the room's messages (raceProtocol.ts), long ones in pieces;
 *   poses   unordered, never resent: a pose that is late is worth nothing (poseStream.ts).
 *
 * Signalling is by hand (raceLink.ts), so there is one description each way and no trickle: a side's
 * description is handed over once its addresses are gathered, or after GATHER_MS with what there is.
 * The only third party is a public STUN server, asked what address this page is seen at; a pair of
 * networks that let nobody in from outside cannot be joined without a relay, which there is none of.
 * Two pages on one network need neither.
 *
 * The guest's side starts looking for the host the moment it has answered, and the host is not there
 * yet: its player still has to carry the answer back. A browser gives those tries up after a while,
 * so until the line is open the guest offers it the host's addresses again (REVIVE_MS), and does not
 * take a `failed` for the end.
 */
import { candidateLines, packSdp, unpackSdp, type PackedSdp } from './sdp';

/** Told this page's public address, and nothing else. The lobby names them (`race.privacy`). */
const ICE_SERVERS: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const GATHER_MS = 2_500;
const REVIVE_MS = 5_000;
/** Under every browser's message limit, whatever the characters. */
const PIECE_CHARS = 15_000;
/** The longest message: a player's river at the size the game lets one be. */
const MESSAGE_MAX_CHARS = 2_200_000;

export interface RacePeerHandlers {
  /** Both channels are open. */
  onOpen(): void;
  onMessage(text: string): void;
  onPose(data: ArrayBuffer): void;
  /** The connection is gone, for good. Once, and never after `close()`. */
  onLost(): void;
}

export interface RacePeer {
  /** This side's description, gathered. */
  readonly local: Promise<PackedSdp>;
  /** The other side's answer (the host's only). */
  accept(answer: PackedSdp): Promise<void>;
  send(text: string): void;
  sendPose(data: ArrayBuffer): void;
  close(): void;
}

const gathered = (pc: RTCPeerConnection): Promise<void> =>
  new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') resolve();
    const timer = window.setTimeout(resolve, GATHER_MS);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState !== 'complete') return;
      window.clearTimeout(timer);
      resolve();
    });
  });

/** `offer`: the host's description, on the guest's side; null opens the connection as the host. */
export function createRacePeer(offer: PackedSdp | null, handlers: RacePeerHandlers): RacePeer {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  // Negotiated: both sides open the same two, so neither waits to be told of them.
  const talk = pc.createDataChannel('talk', { negotiated: true, id: 0 });
  const poses = pc.createDataChannel('poses', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
  poses.binaryType = 'arraybuffer';
  let over = false;
  let open = false;
  let partial = '';
  let revive = 0;

  const end = () => {
    over = true;
    window.clearInterval(revive);
    pc.close();
  };
  const lost = () => {
    if (over) return;
    end();
    handlers.onLost();
  };
  const opened = () => {
    if (over || open || talk.readyState !== 'open' || poses.readyState !== 'open') return;
    open = true;
    window.clearInterval(revive);
    handlers.onOpen();
  };
  talk.onopen = opened;
  poses.onopen = opened;
  talk.onclose = lost;
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'closed' || (pc.connectionState === 'failed' && (open || !offer))) lost();
  };
  // A piece starts with '+' when more follows, '.' when it is the last.
  talk.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (typeof data !== 'string') return;
    partial += data.slice(1);
    if (partial.length > MESSAGE_MAX_CHARS) {
      lost();
      return;
    }
    if (data[0] !== '.') return;
    const text = partial;
    partial = '';
    handlers.onMessage(text);
  };
  poses.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (data instanceof ArrayBuffer) handlers.onPose(data);
  };

  const describe = async (): Promise<PackedSdp> => {
    if (offer) {
      await pc.setRemoteDescription({ type: 'offer', sdp: unpackSdp(offer) });
      await pc.setLocalDescription(await pc.createAnswer());
      revive = window.setInterval(() => {
        for (const candidate of candidateLines(offer.c)) pc.addIceCandidate({ candidate, sdpMid: '0' }).catch(() => {});
      }, REVIVE_MS);
    } else {
      await pc.setLocalDescription(await pc.createOffer());
    }
    await gathered(pc);
    return packSdp(pc.localDescription!.sdp);
  };

  return {
    local: describe(),
    accept: (answer) => pc.setRemoteDescription({ type: 'answer', sdp: unpackSdp(answer) }),
    send(text) {
      if (over || talk.readyState !== 'open') return;
      for (let at = 0; at < text.length || at === 0; at += PIECE_CHARS) {
        talk.send((at + PIECE_CHARS < text.length ? '+' : '.') + text.slice(at, at + PIECE_CHARS));
      }
    },
    sendPose(data) {
      if (!over && poses.readyState === 'open') poses.send(data);
    },
    close: end,
  };
}
