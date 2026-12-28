/**
 * objectMotion — where each drawn object was last frame, as one matrix (#669 A).
 *
 * three's `VelocityNode` reprojects `positionPrevious` through the previous
 * model, view and projection matrices. That is wrong or expensive for most of
 * this scene: a `positionNode` (water, every VFX sheet) or a pre-instance edit
 * (foliage sway) moves `positionLocal` and not `positionPrevious`, so a still
 * blade of grass reads as moving by its own displacement; the decoration pools
 * re-sort their slots, so "last frame's matrix of slot 12" is another tree; and
 * asking for it copies every instance buffer every frame.
 *
 * Here the previous view position is the *current, displaced* view position
 * through one matrix:
 *
 *   previousView = V′ · M′ · M⁻¹ · V⁻¹ · positionView
 *
 * composed on the CPU in doubles (world coordinates run to thousands of metres;
 * the product is a small rigid step near identity, so nothing is lost in f32).
 * Displacement and instance matrices are taken as they are now: a surface that
 * animates on top of its object says so through `motionReactive`.
 *
 * The matrix is affine, so its fourth row is free: element 3 carries the
 * object's reactive amount (`REACTIVE_ELEMENT`), which keeps a moving pool from
 * needing a program of its own.
 */
import * as THREE from 'three';
import { INSTANCES_MOVED } from '../../../rendering/instancing/instancePoolSupport';

/** Column 0, row 3 of the object matrix: 0 in any affine transform, so it carries the object's reactive amount. */
export const REACTIVE_ELEMENT = 3;
/** Instances that moved this frame: their motion is not in the object matrix. */
export const MOVED_INSTANCES_REACTIVE = 0.6;
interface ObjectRecord {
  readonly previous: THREE.Matrix4;
  readonly current: THREE.Matrix4;
  frame: number;
  /** `matrixWorld` changed since the frame before; `delta` is only filled then. */
  moved: boolean;
  delta: THREE.Matrix4 | null;
  instances: number;
  reactive: number;
}

const instancesMoved = (object: THREE.Object3D): number => {
  const counted = object.userData[INSTANCES_MOVED] as number | undefined;
  if (counted !== undefined) return counted;
  const mesh = object as THREE.InstancedMesh;
  return mesh.isInstancedMesh === true ? mesh.instanceMatrix.version : 0;
};

export class ObjectMotion {
  /** V′ · V⁻¹: the whole answer for anything that did not move. */
  readonly cameraDelta = new THREE.Matrix4();
  private readonly records = new WeakMap<THREE.Object3D, ObjectRecord>();
  private readonly cameraWorld = new THREE.Matrix4();
  private readonly previousView = new THREE.Matrix4();
  private readonly out = new THREE.Matrix4();
  private readonly inverse = new THREE.Matrix4();
  private frame = 0;

  /** Start frame `frame`: the camera now, and its view matrix in the last frame that was drawn. */
  begin(frame: number, cameraWorld: THREE.Matrix4, previousView: THREE.Matrix4): void {
    this.frame = frame;
    this.cameraWorld.copy(cameraWorld);
    this.previousView.copy(previousView);
    this.cameraDelta.multiplyMatrices(previousView, cameraWorld);
  }

  /**
   * The object's matrix for this frame, in a scratch the next call overwrites
   * (three uploads an object's uniforms before it asks for the next object's).
   * An object that was not drawn last frame has no previous pose worth using:
   * it counts as still.
   */
  matrixFor(object: THREE.Object3D): THREE.Matrix4 {
    const record = this.advance(object);
    const out = this.out.copy(record.moved && record.delta ? record.delta : this.cameraDelta);
    out.elements[REACTIVE_ELEMENT] = record.reactive;
    return out;
  }

  private advance(object: THREE.Object3D): ObjectRecord {
    const world = object.matrixWorld;
    let record = this.records.get(object);
    if (!record) {
      record = {
        previous: world.clone(),
        current: world.clone(),
        frame: this.frame,
        moved: false,
        delta: null,
        instances: instancesMoved(object),
        reactive: 0,
      };
      this.records.set(object, record);
      return record;
    }
    // A double-sided transparent mesh draws twice in one frame; one answer for both.
    if (record.frame === this.frame) return record;
    const drawnLastFrame = record.frame === this.frame - 1;
    record.frame = this.frame;
    record.previous.copy(drawnLastFrame ? record.current : world);
    record.current.copy(world);

    const instances = instancesMoved(object);
    record.reactive = drawnLastFrame && instances !== record.instances ? MOVED_INSTANCES_REACTIVE : 0;
    record.instances = instances;

    // A collapsed object (scale 0) has no inverse, and draws nothing.
    record.moved = !record.previous.equals(record.current) && record.current.determinant() !== 0;
    if (record.moved) {
      record.delta ??= new THREE.Matrix4();
      record.delta
        .multiplyMatrices(this.previousView, record.previous)
        .multiply(this.inverse.copy(record.current).invert())
        .multiply(this.cameraWorld);
    }
    return record;
  }
}
