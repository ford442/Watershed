#!/usr/bin/env node
/**
 * CI guard: the GLSL material path is gone (#576). No production source under
 * src/ may construct a ShaderMaterial or patch a material through
 * `onBeforeCompile`; every material is a NodeMaterial (TSL). Tests and
 * comments are ignored.
 *
 * A host that truly needs one adds an entry to ALLOWED with the reason. The
 * list is empty and is meant to stay that way.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** path -> why a survivor is intentional. */
const ALLOWED = new Map();

const GLSL_RE = /\bShaderMaterial\b|<shaderMaterial[\s>]|\bonBeforeCompile\b|\bRawShaderMaterial\b/;

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.') || name === '__mocks__') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      walk(p, acc);
      continue;
    }
    if (!/\.(ts|tsx)$/.test(name) || /\.test\.(ts|tsx)$/.test(name)) continue;
    acc.push(p);
  }
  return acc;
}

const posixRel = (abs) => relative(root, abs).replaceAll('\\', '/');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const hits = [];
for (const file of walk(join(root, 'src'))) {
  if (GLSL_RE.test(stripComments(readFileSync(file, 'utf8')))) hits.push(posixRel(file));
}

const unexpected = hits.filter((f) => !ALLOWED.has(f));
const stale = [...ALLOWED.keys()].filter((f) => !hits.includes(f));

if (unexpected.length || stale.length) {
  console.error('[check-no-glsl] FAILED');
  for (const f of unexpected) console.error(`  ${f}: ShaderMaterial / onBeforeCompile — write it as a TSL node material`);
  for (const f of stale) console.error(`  ${f}: allowlisted but no longer a GLSL host — remove it from ALLOWED`);
  process.exit(1);
}
console.log('[check-no-glsl] ok — no ShaderMaterial / onBeforeCompile in src');
