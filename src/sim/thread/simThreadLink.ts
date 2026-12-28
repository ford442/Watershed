/**
 * simThreadLink — the page's end of the sim thread's port (#661 A, simThreadProtocol.ts).
 *
 * A few rows circulate: the newest answer is held for drawing, the rest are on their way
 * there, on their way back, or free. When none is free the sim is behind, and the frame is
 * folded into the next send (its time added, its buttons kept) rather than queued: a queue
 * would replay old input at a player who has moved on. A scripted run turns that off
 * (`lossless`), since there each frame must stay one step.
 */
import type { InputFrame } from '../../input/InputFrame';
import { RunStepField as I, type RunStepQuaternion } from '../../systems/runRecord/runStepLog';
import {
  SIM_THREAD_ROW,
  SimThreadField as F,
  type SimThreadCommand,
  type SimThreadConfig,
  type SimThreadReply,
  type SimThreadSnapshot,
} from './simThreadProtocol';

/** One held for drawing, two for a frame's round trip, one spare for a late answer. */
const ROWS = 4;

/** The part of a MessagePort this uses. */
export interface SimThreadPort {
  onmessage: ((event: MessageEvent<SimThreadReply>) => void) | null;
  postMessage(message: SimThreadCommand, transfer: Transferable[]): void;
  close(): void;
}

export interface SimThreadLinkEvents {
  /** The run is built and `newest` holds its spawn pose. */
  onReady(): void;
  onError(error: string): void;
}

export class SimThreadLink {
  /** The newest answer to draw from, or null right after a teleport. */
  newest: Float64Array | null = null;
  /** Every second sent so far. */
  clock = 0;
  /** Frames folded into a later send because the sim was behind. */
  folded = 0;
  private readonly free: Float64Array[] = [];
  private readonly snapshots = new Map<number, (snapshot: SimThreadSnapshot) => void>();
  private nextSeq = 1;
  private nextSnapshot = 1;
  /** Answers to sends before this one are from before a teleport. */
  private acceptFrom = 0;
  private heldDt = 0;
  private heldButtons = 0;

  constructor(
    private readonly port: SimThreadPort,
    private readonly events: SimThreadLinkEvents,
    private readonly lossless = false,
  ) {
    for (let i = 0; i < ROWS; i += 1) this.free.push(new Float64Array(SIM_THREAD_ROW));
    port.onmessage = (event) => this.receive(event.data);
  }

  start(config: SimThreadConfig): void {
    this.port.postMessage({ type: 'START', config }, []);
  }

  connectTrace(port: MessagePort): void {
    this.port.postMessage({ type: 'TRACE_CONNECT', port }, [port]);
  }

  private receive(reply: SimThreadReply): void {
    switch (reply.type) {
      case 'READY':
        this.newest = reply.row;
        this.events.onReady();
        return;
      case 'FRAME': {
        if (reply.row[F.SEQ]! < this.acceptFrom) {
          this.free.push(reply.row);
          return;
        }
        if (this.newest) this.free.push(this.newest);
        this.newest = reply.row;
        return;
      }
      case 'SNAPSHOT':
        this.snapshots.get(reply.id)?.(reply.snapshot);
        this.snapshots.delete(reply.id);
        return;
      case 'ERROR':
        this.events.onError(reply.error);
        return;
    }
  }

  /** Send one render frame. Returns its sequence number, or 0 when it was folded into the next. */
  send(input: Readonly<InputFrame>, camera: RunStepQuaternion, dt: number): number {
    const row = this.free.pop() ?? (this.lossless ? new Float64Array(SIM_THREAD_ROW) : null);
    if (!row) {
      this.heldDt += dt;
      this.heldButtons |= input.buttons;
      this.folded += 1;
      return 0;
    }
    const seq = this.nextSeq;
    this.nextSeq += 1;
    const seconds = dt + this.heldDt;
    this.clock += seconds;
    row[I.MOVE_X] = input.moveX;
    row[I.MOVE_Y] = input.moveY;
    row[I.LOOK_DX] = input.lookDX;
    row[I.LOOK_DY] = input.lookDY;
    row[I.PADDLE_L] = input.paddleL;
    row[I.PADDLE_R] = input.paddleR;
    row[I.BUTTONS] = input.buttons | this.heldButtons;
    row[I.QX] = camera.x;
    row[I.QY] = camera.y;
    row[I.QZ] = camera.z;
    row[I.QW] = camera.w;
    row[F.SEQ] = seq;
    row[F.DT] = seconds;
    row[F.CLOCK] = this.clock;
    this.heldDt = 0;
    this.heldButtons = 0;
    this.port.postMessage({ type: 'STEP', row }, [row.buffer]);
    return seq;
  }

  /** Stand the body at a point. Nothing is drawn from the sim until it has answered a later send. */
  teleport(x: number, y: number, z: number): void {
    this.port.postMessage({ type: 'TELEPORT', x, y, z }, []);
    this.acceptFrom = this.nextSeq;
    if (this.newest) this.free.push(this.newest);
    this.newest = null;
  }

  snapshot(): Promise<SimThreadSnapshot> {
    const id = this.nextSnapshot;
    this.nextSnapshot += 1;
    return new Promise((resolve) => {
      this.snapshots.set(id, resolve);
      this.port.postMessage({ type: 'SNAPSHOT', id }, []);
    });
  }

  dispose(): void {
    this.port.onmessage = null;
    this.port.postMessage({ type: 'CLOSE' }, []);
    this.port.close();
  }
}
