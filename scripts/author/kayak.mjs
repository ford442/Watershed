#!/usr/bin/env node
/**
 * author/kayak — writes the authored SOURCES for the kayak and its paddle (#659 C):
 *
 *   node scripts/author/kayak.mjs   →   assets/src/core/kayak.{hull,paddle}.default.glb
 *
 * Original low-poly geometry made by this script (CC0, recorded in each sidecar). Same rules as
 * author/raft-hull: an authoring tool, not a build step; metres, +Y up, bow toward −Z; one mesh,
 * one material, colour in COLOR_0; the mesh never feeds physics (kayakBody.ts declares the
 * collider: 0.6 × 0.32 × 2.7 m). The hull carries its paddler; the paddle is its own prop so it
 * can swing. No randomness: re-running reproduces the same bytes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Document, NodeIO } from '@gltf-transform/core';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const outDir = path.join(rootDir, 'assets', 'src', 'core');

function paint(geometry, color) {
  const count = geometry.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) colors.set([color.r, color.g, color.b], i * 3);
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

/** Non-indexed, flat-shaded, position / normal / color only. */
function part(geometry, color) {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  for (const name of Object.keys(flat.attributes)) {
    if (name !== 'position' && name !== 'normal') flat.deleteAttribute(name);
  }
  flat.computeVertexNormals();
  return paint(flat, new THREE.Color(color));
}

// --- Hull: a loft through eight-sided cross-sections, rockered and pointed at both ends ------------
// [z, half width, keel y, deck y] from bow (−Z) to stern.
const STATIONS = [
  [-1.38, 0.0, 0.03, 0.05],
  [-1.15, 0.11, -0.07, 0.07],
  [-0.75, 0.23, -0.13, 0.09],
  [-0.3, 0.3, -0.16, 0.13],
  [0.25, 0.31, -0.16, 0.12],
  [0.7, 0.25, -0.14, 0.09],
  [1.1, 0.13, -0.09, 0.07],
  [1.36, 0.0, 0.02, 0.05],
];
const HULL = '#d9531e';
const DECK = '#f2a13c';

function ring([z, w, keel, deck]) {
  const chine = keel + (deck - keel) * 0.28;
  const sheer = keel + (deck - keel) * 0.7;
  return [
    [0, keel, z],
    [w * 0.82, chine, z],
    [w, sheer, z],
    [w * 0.55, deck - 0.01, z],
    [0, deck + 0.02 * Math.min(1, w * 6), z],
    [-w * 0.55, deck - 0.01, z],
    [-w, sheer, z],
    [-w * 0.82, chine, z],
  ];
}

function loft(sides, color) {
  const positions = [];
  for (let s = 0; s + 1 < STATIONS.length; s += 1) {
    const a = ring(STATIONS[s]);
    const b = ring(STATIONS[s + 1]);
    for (const i of sides) {
      const j = (i + 1) % a.length;
      positions.push(...a[i], ...b[i], ...b[j], ...a[i], ...b[j], ...a[j]);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  return part(geometry, color);
}

/** Every loft quad must face out of the hull; flip the triangles if the winding came out inward. */
function outward(geometry) {
  const p = geometry.getAttribute('position');
  const n = geometry.getAttribute('normal');
  let dot = 0;
  for (let i = 0; i < p.count; i += 1) dot += p.getX(i) * n.getX(i) + p.getY(i) * n.getY(i);
  if (dot >= 0) return geometry;
  for (let t = 0; t < p.count; t += 3) {
    const b = [p.getX(t + 1), p.getY(t + 1), p.getZ(t + 1)];
    p.setXYZ(t + 1, p.getX(t + 2), p.getY(t + 2), p.getZ(t + 2));
    p.setXYZ(t + 2, ...b);
  }
  geometry.computeVertexNormals();
  return geometry;
}

const hullParts = [
  outward(loft([0, 1, 6, 7], HULL)),
  outward(loft([2, 3, 4, 5], DECK)),
];

const rim = new THREE.TorusGeometry(0.2, 0.035, 4, 10);
rim.rotateX(Math.PI / 2);
rim.scale(1, 1, 1.5);
rim.translate(0, 0.14, 0.05);
hullParts.push(part(rim, '#23211f'));

// The paddler: a life jacket, a head and a helmet.
const torso = new THREE.CylinderGeometry(0.15, 0.17, 0.36, 7);
torso.scale(1, 1, 0.75);
torso.translate(0, 0.31, 0.08);
hullParts.push(part(torso, '#2f6d8c'));
const head = new THREE.IcosahedronGeometry(0.11, 0);
head.translate(0, 0.6, 0.07);
hullParts.push(part(head, '#c9996f'));
const helmet = new THREE.SphereGeometry(0.135, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2);
helmet.translate(0, 0.62, 0.07);
hullParts.push(part(helmet, '#e8e4d8'));
for (const x of [-0.19, 0.19]) {
  const arm = new THREE.BoxGeometry(0.07, 0.07, 0.3);
  arm.rotateX(0.35);
  arm.translate(x, 0.37, -0.08);
  hullParts.push(part(arm, '#2f6d8c'));
}

// --- Paddle: a shaft across X with two feathered blades -------------------------------------------
const shaft = new THREE.CylinderGeometry(0.022, 0.022, 1.7, 6);
shaft.rotateZ(Math.PI / 2);
const paddleParts = [part(shaft, '#2b2b2b')];
for (const [x, feather] of [[-1.03, 0.45], [1.03, -0.45]]) {
  const blade = new THREE.CylinderGeometry(0.11, 0.11, 0.018, 7);
  blade.rotateX(Math.PI / 2);
  blade.scale(2.1, 1, 1);
  blade.rotateX(feather);
  blade.translate(x, 0, 0);
  paddleParts.push(part(blade, '#f5d547'));
}

// --- Write ----------------------------------------------------------------------------------------
async function write(name, parts, roughness) {
  const merged = mergeGeometries(parts, false);
  if (!merged) throw new Error(`${name}: merge failed`);
  const doc = new Document();
  const buffer = doc.createBuffer();
  const accessor = (label, attr) =>
    doc.createAccessor(label).setType('VEC3').setArray(new Float32Array(attr.array)).setBuffer(buffer);
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', accessor('position', merged.getAttribute('position')))
    .setAttribute('NORMAL', accessor('normal', merged.getAttribute('normal')))
    .setAttribute('COLOR_0', accessor('color', merged.getAttribute('color')))
    .setMaterial(doc.createMaterial(name).setBaseColorFactor([1, 1, 1, 1]).setRoughnessFactor(roughness).setMetallicFactor(0));
  const node = doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim));
  doc.createScene(name).addChild(node);
  doc.getRoot().setDefaultScene(doc.getRoot().listScenes()[0]);
  doc.getRoot().getAsset().generator = 'watershed scripts/author/kayak.mjs';
  fs.mkdirSync(outDir, { recursive: true });
  const bytes = await new NodeIO().writeBinary(doc);
  fs.writeFileSync(path.join(outDir, `${name}.glb`), bytes);
  fs.writeFileSync(
    path.join(outDir, `${name}.json`),
    `${JSON.stringify({ licence: 'CC0-1.0', source: 'scripts/author/kayak.mjs', lods: [{ distance: 0 }] }, null, 2)}\n`,
  );
  console.log(`author/kayak: ${name}.glb (${bytes.byteLength} B, ${merged.getAttribute('position').count / 3} triangles)`);
}

await write('kayak.hull.default', hullParts, 0.5);
await write('kayak.paddle.default', paddleParts, 0.6);
