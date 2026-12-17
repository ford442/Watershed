#!/usr/bin/env node
/**
 * author/biome-packs — writes the authored SOURCES for the five biome packs (#597 C.1):
 *
 *   node scripts/author/biome-packs.mjs            # every pack
 *   node scripts/author/biome-packs.mjs glacial    # one pack
 *
 *   → assets/src/{glacial,lumber,hydro,canyon,delta}/<prop>.glb + <prop>.json (LOD ladder, licence)
 *
 * An authoring tool, not a build step (like author/raft-hull.mjs): its output is committed as
 * the source scripts/build-assets.mjs compresses into public/packs/<pack>/. Any of these .glb
 * files can be replaced by a DCC export (Blender, a CC0 scan) with no code change, as long as
 * it keeps the conventions below and its sidecar names its licence and source.
 *
 * Conventions every biome prop keeps (AssetRegistry and the instance pools rely on them):
 *   - metres, +Y up, origin at the centre of the footprint on the ground (y = 0 is where the
 *     placement's height puts it), so a pack mesh replaces a primitive under the same matrix;
 *   - one mesh, one white-based material, colour in COLOR_0 (a pool material multiplies it);
 *   - no textures (the pack stays a pure geometry download; biome texture sets come from
 *     public/textures/ through the biome palette), no UVs: the river surface graph is
 *     triplanar.
 *
 * Every prop is an original made here, from a fixed-seed PRNG per prop, so re-running the
 * script reproduces the same bytes; they are released CC0-1.0 with the rest of the repo's
 * authored assets (the licence each sidecar records and the manifest carries).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Document, NodeIO } from '@gltf-transform/core';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const srcRoot = path.join(rootDir, 'assets', 'src');
const LICENCE = { licence: 'CC0-1.0', source: 'scripts/author/biome-packs.mjs' };

/** Default LOD ladder for a prop of `size` metres (the larger, the later it drops detail). */
const ladder = (size) => [
  { distance: 0 },
  { ratio: 0.5, error: 0.01, distance: Math.round(12 + size * 6) },
  { ratio: 0.2, error: 0.03, distance: Math.round(30 + size * 14) },
];

/** mulberry32 — fixed seed per prop, so each source is reproducible on its own. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function seedOf(name) {
  let h = 2166136261;
  for (let i = 0; i < name.length; i += 1) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A prop's toolbox: its own PRNG and the shape helpers that draw from it. */
function kit(name) {
  const rand = rng(seedOf(name));
  const jitter = (amount) => (rand() * 2 - 1) * amount;
  const parts = [];

  /** Paint per vertex: `color(pos, normal) → THREE.Color`. */
  const paint = (geo, color) => {
    const pos = geo.getAttribute('position');
    const nrm = geo.getAttribute('normal');
    const out = new Float32Array(pos.count * 3);
    const p = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (let i = 0; i < pos.count; i += 1) {
      p.fromBufferAttribute(pos, i);
      n.fromBufferAttribute(nrm, i);
      const c = typeof color === 'function' ? color(p, n) : color;
      out[i * 3] = c.r;
      out[i * 3 + 1] = c.g;
      out[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(out, 3));
    return geo;
  };

  const add = (geo, color) => {
    const flat = geo.index ? geo.toNonIndexed() : geo;
    flat.deleteAttribute('uv');
    flat.computeVertexNormals();
    parts.push(paint(flat, color));
    return flat;
  };

  /** A lumpy rock: an icosphere displaced by low-frequency noise, its base flattened. */
  const rock = (radius, { detail = 2, lumps = 0.28, squash = 0.7, flatten = 0.15, stretch = [1, 1, 1] } = {}) => {
    const geo = new THREE.IcosahedronGeometry(radius, detail);
    const merged = mergeVertices(geo); // shared vertices displace together: no cracks
    const pos = merged.getAttribute('position');
    const centres = Array.from({ length: 5 }, () => new THREE.Vector3(jitter(1), jitter(1), jitter(1)).normalize());
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i += 1) {
      v.fromBufferAttribute(pos, i);
      const dir = v.clone().normalize();
      let bump = 0;
      for (const c of centres) bump += Math.max(0, dir.dot(c)) ** 3;
      const r = radius * (1 + lumps * (bump - 0.5) + jitter(lumps * 0.15));
      v.copy(dir).multiplyScalar(r);
      v.set(v.x * stretch[0], v.y * squash * stretch[1], v.z * stretch[2]);
      if (v.y < -radius * squash * (1 - flatten)) v.y = -radius * squash * (1 - flatten);
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    merged.computeBoundingBox();
    merged.translate(0, -merged.boundingBox.min.y, 0);
    return merged;
  };

  /** A log: a tapered, slightly bent cylinder along X with end grain. */
  const log = (length, radius, { segments = 10, bend = 0.04 } = {}) => {
    const geo = new THREE.CylinderGeometry(radius * 0.92, radius, length, segments, 6, false);
    const pos = geo.getAttribute('position');
    const sag = jitter(bend);
    for (let i = 0; i < pos.count; i += 1) {
      const along = pos.getY(i) / (length / 2);
      pos.setX(i, pos.getX(i) + sag * (1 - along * along) * length);
    }
    geo.rotateZ(Math.PI / 2);
    return geo;
  };

  const tone = (hex, h = 0.01, s = 0.04, l = 0.05) => new THREE.Color(hex).offsetHSL(jitter(h), jitter(s), jitter(l));
  return { rand, jitter, add, rock, log, tone, parts };
}

/** A two-tone painter: `top` on faces whose normal points up past `threshold`, else `side`. */
const byNormal = (top, side, threshold = 0.6) => (_p, n) => (n.y > threshold ? top : side);
/** Height gradient from `low` at y=0 to `high` at y=`height`. */
const byHeight = (low, high, height) => (p) => low.clone().lerp(high, THREE.MathUtils.clamp(p.y / height, 0, 1));

// --- the packs --------------------------------------------------------------------------------

const PACKS = {
  glacial: {
    'glacial.serac': (k) => {
      // A leaning ice tower: stacked, faceted blocks narrowing upward.
      let y = 0;
      for (let i = 0; i < 4; i += 1) {
        const w = 1.6 - i * 0.3 + k.jitter(0.1);
        const h = 1.1 + k.jitter(0.2);
        const geo = new THREE.CylinderGeometry(w * 0.7, w, h, 6, 1);
        geo.rotateY(k.rand() * Math.PI);
        geo.translate(i * 0.12, y + h / 2, k.jitter(0.1));
        k.add(geo, byNormal(new THREE.Color('#eef8ff'), k.tone('#9fd0ea', 0.01, 0.05, 0.04)));
        y += h * 0.92;
      }
    },
    'glacial.ice-shelf': (k) => {
      const geo = new THREE.BoxGeometry(4.2, 0.45, 2.6, 6, 1, 4);
      const pos = geo.getAttribute('position');
      for (let i = 0; i < pos.count; i += 1) {
        if (pos.getY(i) > 0) pos.setY(i, pos.getY(i) + k.jitter(0.08));
        pos.setX(i, pos.getX(i) + k.jitter(0.12));
        pos.setZ(i, pos.getZ(i) + k.jitter(0.12));
      }
      geo.translate(0, 0.225, 0);
      k.add(geo, byNormal(new THREE.Color('#f4fbff'), new THREE.Color('#7fb8d6')));
    },
    'glacial.ice-chunk': (k) => {
      k.add(k.rock(0.6, { detail: 0, lumps: 0.4, squash: 0.65 }), byNormal(new THREE.Color('#e6f6ff'), k.tone('#a9d8ef')));
    },
    'glacial.icicle-cluster': (k) => {
      const base = new THREE.BoxGeometry(1.4, 0.18, 0.5);
      base.translate(0, 1.9, 0);
      k.add(base, new THREE.Color('#dff1fb'));
      for (let i = 0; i < 7; i += 1) {
        const len = 0.6 + k.rand() * 1.2;
        const geo = new THREE.ConeGeometry(0.05 + k.rand() * 0.05, len, 5);
        geo.rotateX(Math.PI);
        geo.translate(-0.6 + i * 0.2 + k.jitter(0.04), 1.9 - len / 2, k.jitter(0.12));
        k.add(geo, k.tone('#cfeefe', 0.01, 0.04, 0.05));
      }
    },
    'glacial.erratic': (k) => {
      k.add(k.rock(1.1, { lumps: 0.3, squash: 0.75 }), byNormal(new THREE.Color('#e8eef2'), k.tone('#6d7a86')));
    },
    'glacial.snow-drift': (k) => {
      const geo = k.rock(1.3, { detail: 2, lumps: 0.12, squash: 0.3, stretch: [1.6, 1, 1] });
      k.add(geo, byHeight(new THREE.Color('#cfdbe6'), new THREE.Color('#ffffff'), 0.5));
    },
  },

  lumber: {
    'lumber.log': (k) => {
      const geo = k.log(4, 0.28);
      geo.translate(0, 0.28, 0);
      k.add(geo, byNormal(new THREE.Color('#c89f6a'), k.tone('#5a3d24'), 0.9));
    },
    'lumber.log-pile': (k) => {
      const rows = [4, 3, 2];
      rows.forEach((count, row) => {
        for (let i = 0; i < count; i += 1) {
          const r = 0.24 + k.jitter(0.03);
          const geo = k.log(3.2 + k.jitter(0.3), r, { segments: 9 });
          geo.rotateY(Math.PI / 2);
          geo.translate(0, 0.25 + row * 0.42, (i - (count - 1) / 2) * 0.5 + k.jitter(0.03));
          k.add(geo, (_p, n) => (Math.abs(n.z) > 0.9 ? new THREE.Color('#cfa36e') : k.tone('#5b3b22')));
        }
      });
    },
    'lumber.stump': (k) => {
      const geo = new THREE.CylinderGeometry(0.45, 0.6, 0.7, 12, 2);
      geo.translate(0, 0.35, 0);
      k.add(geo, byNormal(new THREE.Color('#c79d66'), k.tone('#4f3420'), 0.8));
      for (let i = 0; i < 4; i += 1) {
        const root = new THREE.ConeGeometry(0.16, 0.9, 6);
        root.rotateZ(Math.PI / 2.4);
        root.translate(0.55, 0.08, 0);
        root.rotateY((i / 4) * Math.PI * 2 + k.jitter(0.3));
        k.add(root, k.tone('#4a301d'));
      }
    },
    'lumber.trestle-post': (k) => {
      for (const x of [-0.5, 0.5]) {
        const post = new THREE.BoxGeometry(0.28, 4, 0.28);
        post.translate(x, 2, 0);
        k.add(post, k.tone('#6b4a2c'));
      }
      for (const y of [1.2, 2.8]) {
        const brace = new THREE.BoxGeometry(1.4, 0.16, 0.18);
        brace.rotateZ(y < 2 ? 0.45 : -0.45);
        brace.translate(0, y, 0.2);
        k.add(brace, k.tone('#7a5634'));
      }
      const cap = new THREE.BoxGeometry(1.6, 0.25, 0.4);
      cap.translate(0, 4.1, 0);
      k.add(cap, k.tone('#5d3f25'));
    },
    'lumber.plank-stack': (k) => {
      for (let i = 0; i < 6; i += 1) {
        const plank = new THREE.BoxGeometry(2.6, 0.06, 0.3);
        plank.rotateY(k.jitter(0.08));
        plank.translate(k.jitter(0.08), 0.03 + i * 0.065, (i % 3) * 0.32 - 0.32);
        k.add(plank, k.tone('#a27a4f', 0.01, 0.05, 0.06));
      }
    },
    'lumber.flume-board': (k) => {
      const floor = new THREE.BoxGeometry(3, 0.08, 1.2);
      floor.translate(0, 0.04, 0);
      k.add(floor, k.tone('#7f5c38'));
      for (const z of [-0.6, 0.6]) {
        const wall = new THREE.BoxGeometry(3, 0.6, 0.08);
        wall.translate(0, 0.34, z);
        k.add(wall, byHeight(new THREE.Color('#3f5a2a'), k.tone('#8a6440'), 0.4));
      }
    },
  },

  hydro: {
    'hydro.grate': (k) => {
      const frame = new THREE.BoxGeometry(2.4, 0.12, 0.12);
      for (const y of [0.06, 1.94]) {
        const g = frame.clone();
        g.translate(0, y, 0);
        k.add(g, new THREE.Color('#5c6166'));
      }
      for (let i = 0; i < 9; i += 1) {
        const bar = new THREE.CylinderGeometry(0.035, 0.035, 1.9, 6);
        bar.translate(-1.1 + i * 0.275, 1, 0);
        k.add(bar, k.tone('#6b5a4a', 0.01, 0.1, 0.05)); // rust varies bar to bar
      }
    },
    'hydro.rebar-bundle': (k) => {
      for (let i = 0; i < 7; i += 1) {
        const len = 1.4 + k.rand() * 1.2;
        const bar = new THREE.CylinderGeometry(0.025, 0.025, len, 5);
        bar.rotateZ(k.jitter(0.5));
        bar.rotateX(k.jitter(0.3));
        bar.translate(k.jitter(0.15), len / 2 - 0.1, k.jitter(0.15));
        k.add(bar, k.tone('#7a4a2a', 0.02, 0.1, 0.06));
      }
      const stub = k.rock(0.35, { detail: 1, lumps: 0.2, squash: 0.6 });
      k.add(stub, k.tone('#8d8c86'));
    },
    'hydro.spillway-lip': (k) => {
      const shape = new THREE.Shape();
      shape.moveTo(0, 0);
      shape.lineTo(1.6, 0);
      shape.quadraticCurveTo(1.6, 1.2, 0.5, 1.2);
      shape.lineTo(0, 1.2);
      shape.lineTo(0, 0);
      const geo = new THREE.ExtrudeGeometry(shape, { depth: 4, bevelEnabled: false, curveSegments: 6 });
      geo.translate(-0.8, 0, -2);
      k.add(geo, byNormal(new THREE.Color('#b8b4aa'), (p) => (p.y < 0.3 ? new THREE.Color('#4a5a3c') : new THREE.Color('#9b978d')), 0.7));
    },
    'hydro.concrete-block': (k) => {
      const geo = new THREE.BoxGeometry(1.2, 0.9, 1.2, 2, 2, 2);
      const pos = geo.getAttribute('position');
      for (let i = 0; i < pos.count; i += 1) pos.setXYZ(i, pos.getX(i) + k.jitter(0.03), pos.getY(i) + k.jitter(0.03), pos.getZ(i) + k.jitter(0.03));
      geo.translate(0, 0.45, 0);
      geo.rotateY(k.rand() * 0.6);
      k.add(geo, byHeight(new THREE.Color('#5b5e4c'), k.tone('#a6a39a'), 0.4));
    },
    'hydro.pipe-section': (k) => {
      const outer = new THREE.CylinderGeometry(0.6, 0.6, 2.4, 14, 1, true);
      outer.rotateZ(Math.PI / 2);
      outer.translate(0, 0.6, 0);
      k.add(outer, k.tone('#8f8b82'));
      const inner = new THREE.CylinderGeometry(0.5, 0.5, 2.4, 14, 1, true);
      inner.scale(-1, 1, 1); // inward faces
      inner.rotateZ(Math.PI / 2);
      inner.translate(0, 0.6, 0);
      k.add(inner, new THREE.Color('#3b3a36'));
      for (const x of [-1.2, 1.2]) {
        const rim = new THREE.TorusGeometry(0.55, 0.06, 5, 14);
        rim.rotateY(Math.PI / 2);
        rim.translate(x, 0.6, 0);
        k.add(rim, new THREE.Color('#7b776e'));
      }
    },
    'hydro.warning-post': (k) => {
      const post = new THREE.CylinderGeometry(0.08, 0.1, 1.6, 8);
      post.translate(0, 0.8, 0);
      k.add(post, (p) => (Math.floor(p.y / 0.2) % 2 === 0 ? new THREE.Color('#d9a21a') : new THREE.Color('#222222')));
      const sign = new THREE.BoxGeometry(0.6, 0.4, 0.04);
      sign.translate(0, 1.45, 0.1);
      k.add(sign, new THREE.Color('#e0b020'));
    },
  },

  canyon: {
    'canyon.boulder': (k) => {
      k.add(k.rock(1.2, { lumps: 0.32, squash: 0.72 }), (p) =>
        new THREE.Color('#b5532f').lerp(new THREE.Color('#e0a070'), (Math.sin(p.y * 9) + 1) * 0.25),
      );
    },
    'canyon.hoodoo': (k) => {
      let y = 0;
      for (let i = 0; i < 5; i += 1) {
        const r = 0.55 - i * 0.05 + (i % 2 ? -0.08 : 0.04);
        const h = 0.7 + k.jitter(0.08);
        const geo = new THREE.CylinderGeometry(r * 0.9, r, h, 9, 1);
        geo.translate(k.jitter(0.04), y + h / 2, k.jitter(0.04));
        k.add(geo, k.tone(i % 2 ? '#c76a3c' : '#e3a676', 0.01, 0.04, 0.04));
        y += h;
      }
      const cap = k.rock(0.6, { detail: 1, squash: 0.45 });
      cap.translate(0, y - 0.05, 0);
      k.add(cap, new THREE.Color('#8c4a2c'));
    },
    'canyon.slab': (k) => {
      const geo = new THREE.BoxGeometry(2.6, 0.35, 1.6, 4, 1, 3);
      const pos = geo.getAttribute('position');
      for (let i = 0; i < pos.count; i += 1) pos.setXYZ(i, pos.getX(i) + k.jitter(0.1), pos.getY(i) + k.jitter(0.04), pos.getZ(i) + k.jitter(0.1));
      geo.rotateZ(0.12);
      geo.translate(0, 0.32, 0);
      k.add(geo, byNormal(new THREE.Color('#d99566'), new THREE.Color('#a4472a')));
    },
    'canyon.rubble': (k) => {
      for (let i = 0; i < 6; i += 1) {
        const r = 0.18 + k.rand() * 0.22;
        const geo = k.rock(r, { detail: 0, lumps: 0.35, squash: 0.7 });
        geo.translate(k.jitter(0.8), 0, k.jitter(0.8));
        k.add(geo, k.tone('#b8603a', 0.01, 0.05, 0.08));
      }
    },
    'canyon.arch-fragment': (k) => {
      const geo = new THREE.TorusGeometry(1.6, 0.42, 6, 10, Math.PI);
      const pos = geo.getAttribute('position');
      for (let i = 0; i < pos.count; i += 1) pos.setXYZ(i, pos.getX(i) + k.jitter(0.06), pos.getY(i) + k.jitter(0.06), pos.getZ(i) + k.jitter(0.06));
      k.add(geo, (p) => new THREE.Color('#a8492b').lerp(new THREE.Color('#e5a878'), THREE.MathUtils.clamp(p.y / 2, 0, 1)));
    },
    'canyon.ledge': (k) => {
      const geo = new THREE.BoxGeometry(3.2, 0.5, 1.1, 5, 1, 2);
      const pos = geo.getAttribute('position');
      for (let i = 0; i < pos.count; i += 1) {
        if (pos.getZ(i) > 0) pos.setZ(i, pos.getZ(i) + k.jitter(0.2));
        pos.setY(i, pos.getY(i) + k.jitter(0.05));
      }
      geo.translate(0, 0.25, 0);
      k.add(geo, byNormal(new THREE.Color('#e0a272'), new THREE.Color('#b0532f')));
    },
  },

  delta: {
    'delta.reed-clump': (k) => {
      for (let i = 0; i < 14; i += 1) {
        const h = 1.1 + k.rand() * 0.9;
        const blade = new THREE.ConeGeometry(0.035, h, 4);
        blade.translate(0, h / 2, 0);
        blade.rotateZ(k.jitter(0.25));
        blade.rotateX(k.jitter(0.25));
        blade.translate(k.jitter(0.35), 0, k.jitter(0.35));
        k.add(blade, byHeight(new THREE.Color('#4d5a2a'), k.tone('#b9b46a', 0.02, 0.06, 0.06), h));
      }
    },
    'delta.sandbar': (k) => {
      const geo = k.rock(2.2, { detail: 2, lumps: 0.1, squash: 0.12, stretch: [1.8, 1, 0.9] });
      k.add(geo, byHeight(new THREE.Color('#9a8763'), new THREE.Color('#e3cf9f'), 0.3));
    },
    'delta.driftwood': (k) => {
      const geo = k.log(3.4, 0.2, { segments: 8, bend: 0.06 });
      geo.translate(0, 0.18, 0);
      k.add(geo, (_p, n) => (Math.abs(n.x) > 0.9 ? new THREE.Color('#d8cdb6') : k.tone('#a99d86', 0.01, 0.03, 0.06)));
      const branch = k.log(1.2, 0.08, { segments: 6 });
      branch.rotateY(0.7);
      branch.translate(0.6, 0.3, 0.35);
      k.add(branch, new THREE.Color('#b8ad96'));
    },
    'delta.driftwood-snag': (k) => {
      const trunk = new THREE.CylinderGeometry(0.12, 0.22, 2.2, 8, 3);
      trunk.rotateZ(0.5);
      trunk.translate(0.5, 0.9, 0);
      k.add(trunk, k.tone('#9c917c'));
      for (let i = 0; i < 4; i += 1) {
        const root = new THREE.ConeGeometry(0.08, 0.9, 5);
        root.rotateZ(Math.PI / 2.2);
        root.translate(0.35, 0.05, 0);
        root.rotateY((i / 4) * Math.PI * 2 + k.jitter(0.4));
        k.add(root, new THREE.Color('#857b68'));
      }
    },
    'delta.mud-mound': (k) => {
      k.add(k.rock(0.9, { detail: 1, lumps: 0.2, squash: 0.35 }), byHeight(new THREE.Color('#3e3626'), new THREE.Color('#6d5f44'), 0.35));
    },
    'delta.cattail': (k) => {
      for (let i = 0; i < 5; i += 1) {
        const h = 1.4 + k.rand() * 0.6;
        const stem = new THREE.CylinderGeometry(0.015, 0.02, h, 4);
        stem.translate(k.jitter(0.25), h / 2, k.jitter(0.25));
        k.add(stem, new THREE.Color('#5f6b31'));
        const head = new THREE.CylinderGeometry(0.045, 0.045, 0.28, 6);
        const box = new THREE.Box3().setFromBufferAttribute(stem.getAttribute('position'));
        head.translate((box.min.x + box.max.x) / 2, h - 0.25, (box.min.z + box.max.z) / 2);
        k.add(head, new THREE.Color('#5a3a20'));
      }
    },
  },
};

/** Every pack and prop id this script authors (AssetRegistry's PROP_PACKS repeats the list). */
export const BIOME_PACK_PROPS = Object.fromEntries(Object.entries(PACKS).map(([pack, props]) => [pack, Object.keys(props)]));

async function writeProp(io, pack, name, build) {
  const k = kit(name);
  build(k);
  const merged = mergeGeometries(k.parts, false);
  if (!merged) throw new Error(`${name}: merge failed`);
  merged.computeBoundingBox();
  const size = merged.boundingBox.getSize(new THREE.Vector3()).length();

  const doc = new Document();
  const buffer = doc.createBuffer();
  const accessor = (attrName, attr, type) =>
    doc.createAccessor(attrName).setType(type).setArray(new Float32Array(attr.array)).setBuffer(buffer);
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', accessor('position', merged.getAttribute('position'), 'VEC3'))
    .setAttribute('NORMAL', accessor('normal', merged.getAttribute('normal'), 'VEC3'))
    .setAttribute('COLOR_0', accessor('color', merged.getAttribute('color'), 'VEC3'))
    .setMaterial(doc.createMaterial(`${pack}.surface`).setBaseColorFactor([1, 1, 1, 1]).setRoughnessFactor(0.9).setMetallicFactor(0));
  const mesh = doc.createMesh(name).addPrimitive(prim);
  doc.createScene(name).addChild(doc.createNode(name).setMesh(mesh));
  doc.getRoot().setDefaultScene(doc.getRoot().listScenes()[0]);
  doc.getRoot().getAsset().generator = 'watershed scripts/author/biome-packs.mjs';

  const dir = path.join(srcRoot, pack);
  fs.mkdirSync(dir, { recursive: true });
  const bytes = await io.writeBinary(doc);
  fs.writeFileSync(path.join(dir, `${name}.glb`), bytes);
  // A prop of a few dozen triangles gains nothing from a simplified level.
  const triangles = merged.getAttribute('position').count / 3;
  const sidecar = { ...LICENCE, lods: triangles < 120 ? [{ distance: 0 }] : ladder(size) };
  fs.writeFileSync(path.join(dir, `${name}.json`), `${JSON.stringify(sidecar, null, 2)}\n`);
  console.log(`  ${pack}/${name}: ${bytes.byteLength} B, ${merged.getAttribute('position').count / 3} triangles`);
}

async function main() {
  const only = process.argv.slice(2);
  const io = new NodeIO();
  for (const [pack, props] of Object.entries(PACKS)) {
    if (only.length > 0 && !only.includes(pack)) continue;
    for (const [name, build] of Object.entries(props)) await writeProp(io, pack, name, build);
  }
  console.log('author/biome-packs: done — run `pnpm build:assets` to compress them into public/packs/.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
