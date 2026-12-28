// @vitest-environment node
/**
 * The kayak against a synthetic surface field (#659 acceptance): a current running downstream and,
 * behind one boulder, a slack eddy. Nothing in the kayak knows about eddies — the stop, the turn
 * at the eddy line and the burst on the way out all come from the water under the keel points.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadRapier, type Rapier } from '../../physics/rapierModule';
import { createKayakRig, type SyntheticFlow } from '../../testing/kayakRig';

/** The boulder sits at (0, −10); downstream is −z, so its eddy trails toward −z. */
const EDDY = { halfWidth: 1.5, head: -10, tail: -40 };
const behindBoulder: SyntheticFlow = (x, z) =>
  Math.abs(x) < EDDY.halfWidth && z < EDDY.head && z > EDDY.tail ? { u: 0, w: 0.05 } : { u: 0, w: -1 };
const openRiver: SyntheticFlow = () => ({ u: 0, w: -1 });
const stillWater: SyntheticFlow = () => ({ u: 0, w: 0 });

let rapier: Rapier;
beforeAll(async () => {
  rapier = await loadRapier();
});

/** Ferrying in from the current beside the eddy, bow toward the slack behind the boulder. */
const INTO_THE_EDDY = { x: 3, z: -16, yaw: Math.PI / 2, vx: -2, vz: -2.5 };

/**
 * Catch the eddy, then peel out: sweep on the upstream side and edge downstream until the bow is
 * round, then paddle straight.
 */
function catchAndPeelOut(flow: SyntheticFlow) {
  const rig = createKayakRig(rapier, flow, INTO_THE_EDDY);
  rig.step(240);
  const caught = { ...rig.pose(), catches: rig.state().catches };
  rig.input.moveY = 1;
  rig.input.moveX = 1;
  rig.input.paddleL = 1;
  rig.step(120);
  rig.input.moveX = 0;
  rig.input.paddleL = 0;
  rig.step(90);
  const peeled = { ...rig.pose(), peels: rig.state().peels };
  rig.dispose();
  return { caught, peeled };
}

describe('the kayak on a synthetic eddy', () => {
  it('stops dead in the slack behind the boulder, bow swung upstream', () => {
    const eddy = createKayakRig(rapier, behindBoulder, INTO_THE_EDDY);
    const river = createKayakRig(rapier, openRiver, INTO_THE_EDDY);
    eddy.step(240);
    river.step(240);
    expect(river.pose().speed).toBeGreaterThan(2);
    expect(eddy.pose().speed).toBeLessThan(0.6);
    expect(Math.abs(eddy.pose().yaw)).toBeGreaterThan(Math.PI / 2);
    expect(eddy.state().catches).toBe(1);
    eddy.dispose();
    river.dispose();
  });

  it('turns across the eddy line with no paddle: the current takes the bow, the slack holds the stern', () => {
    // Broadside on the line, bow toward +x (in the current), stern in the eddy.
    const rig = createKayakRig(rapier, behindBoulder, { x: EDDY.halfWidth, z: -20, yaw: -Math.PI / 2 });
    rig.step(60);
    // Bow swept downstream: the yaw comes round from −π/2 toward 0.
    expect(rig.pose().yaw).toBeGreaterThan(-Math.PI / 2 + 0.4);
    rig.dispose();
  });

  it('leaves the eddy with a burst the same strokes do not find on still water', () => {
    const river = catchAndPeelOut(behindBoulder);
    const still = catchAndPeelOut(stillWater);
    expect(Math.abs(river.peeled.x)).toBeGreaterThan(EDDY.halfWidth);
    expect(river.peeled.speed).toBeGreaterThan(river.caught.speed + 3);
    expect(river.peeled.speed).toBeGreaterThan(still.peeled.speed + 1);
    expect(river.peeled.peels).toBe(1);
  });

  it('forgets an eddy paddled out of into water that never moves', () => {
    let still = false;
    const rig = createKayakRig(rapier, (x, z) => (still ? { u: 0, w: 0 } : behindBoulder(x, z)), INTO_THE_EDDY);
    rig.step(240);
    expect(rig.state().inEddy).toBe(true);
    still = true;
    rig.input.moveY = 1;
    rig.step(600);
    expect(rig.state().inEddy).toBe(false);
    expect(rig.state().peels).toBe(0);
    rig.dispose();
  });

  it('is the same three times over', () => {
    const first = catchAndPeelOut(behindBoulder);
    expect(catchAndPeelOut(behindBoulder)).toEqual(first);
    expect(catchAndPeelOut(behindBoulder)).toEqual(first);
  });
});
