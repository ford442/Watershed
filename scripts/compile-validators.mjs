#!/usr/bin/env node
/**
 * compile-validators.mjs — precompile the JSON-Schema validators (#485 C).
 *
 * `levelValidator.ts` / `reachValidator.ts` used to build an `Ajv` instance (plus
 * `ajv-formats`, plus `fast-uri`) in the player's browser just to compile two schemas
 * this repo authors. This is the dev-time half: it turns each schema into a
 * self-contained ES module with `ajv/dist/standalone`, checked in next to the schema:
 *
 *   src/formats/level.schema.json -> src/formats/level.validate.ts
 *   src/formats/reach.schema.json -> src/formats/reach.validate.ts
 *   src/formats/run.schema.json   -> src/formats/run.validate.ts   (the league service's, #660: no page loads it)
 *
 * The output is TypeScript (#535 A): the ajv body itself is `// @ts-nocheck` (it is
 * generated, and ajv's standalone code is plain JS), but the exported handle carries a
 * declared `SchemaValidateFunction` type, so callers get a typed import without a
 * sidecar `.d.ts`, `allowJs`, or an entry in an untyped-module allowlist.
 *
 * `ajv` is a devDependency (this script + the drift tests); nothing under src/ imports it.
 *
 *   node scripts/compile-validators.mjs           # (re)write the checked-in files
 *   node scripts/compile-validators.mjs --check   # exit 1 if a checked-in file is stale
 *
 * `src/formats/validators.drift.test.ts` runs the same comparison under `pnpm test`, so a
 * schema edit without a regeneration fails CI.
 *
 * Options mirror what the runtime used (`allErrors`, strict mode) except the size trims below and
 * FIRST_ERROR_ONLY.
 * Every kB here is in the boot entry (both validators are reachable from src/index.tsx), so
 * the generated code is trimmed of what no caller reads, ~54 kB minified for the pair:
 *
 *   - `verbose` off: it attaches `data`/`schema`/`parentSchema` to every error (~48 kB per
 *     validator). The one thing callers read from it, `err.data`, is recovered from
 *     `instancePath` by `valueAtPointer`.
 *   - `schemaPath` blanked (`""`): ~390 long unique strings per validator, ~25 kB minified
 *     each. Nothing reads it; `instancePath`, `keyword`, `params` and `message` are untouched.
 *   - annotation text (`description` / `title` / `$comment` / `examples`) removed from the
 *     schema before compiling: it has no effect on validation but the standalone code embeds
 *     the whole schema object (`params.allowedValues` reads from it).
 *
 * `validators.drift.test.ts` pins all of it: verdicts and every error field except
 * `schemaPath` equal a verbose ajv on the full schema, over authored and mutated documents.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import standaloneCode from 'ajv/dist/standalone/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORMATS_DIR = path.join(REPO_ROOT, 'src/formats');

/** Schemas compiled into the runtime graph. persistence.schema.json is deliberately
 *  absent: PersistenceSystem validates its own tiny shape with a hand-written guard. */
export const VALIDATORS = ['level', 'reach', 'run'];
/** Validators that stop at the first error. `allErrors` is for an author reading what is wrong with
 *  a map; on a stranger's request it is an amplifier (one error object per bad array item). */
export const FIRST_ERROR_ONLY = ['run'];
/** Validators that also export the schema they were compiled from, and who reads it. */
const SCHEMA_EXPORTS = new Set([
  'level', // the Workshop's schema-driven segment form (src/workshop/schemaForm/segmentFields.ts, #611 B)
]);

/** The only ajv runtime helper the generated code calls for these schemas
 *  (`minLength` / `maxLength`), inlined so the output has no import at all. Any other
 *  `require(...)` in the output means a schema started using a feature that needs more
 *  (formats, uniqueItems on objects, ...): fail loudly rather than ship a broken file. */
const INLINED_HELPERS = {
  'ajv/dist/runtime/ucs2length': `function ucs2length(str) {
  const len = str.length;
  let length = 0;
  let pos = 0;
  let value;
  while (pos < len) {
    length++;
    value = str.charCodeAt(pos++);
    if (value >= 0xd800 && value <= 0xdbff && pos < len) {
      value = str.charCodeAt(pos);
      if ((value & 0xfc00) === 0xdc00) pos++;
    }
  }
  return length;
}`,
};

/** Annotation keywords whose string/array value never affects validation. A *property* that
 *  happens to be named `description` has an object value and is therefore kept. */
const ANNOTATIONS = ['description', 'title', '$comment', 'examples'];
function stripAnnotations(node) {
  if (Array.isArray(node)) return node.map(stripAnnotations);
  if (node === null || typeof node !== 'object') return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    const isAnnotation = ANNOTATIONS.includes(key) && (typeof value === 'string' || Array.isArray(value));
    if (!isAnnotation) out[key] = stripAnnotations(value);
  }
  return out;
}

export function schemaPath(name) {
  return path.join(FORMATS_DIR, `${name}.schema.json`);
}
export function outputPaths(name) {
  return { ts: path.join(FORMATS_DIR, `${name}.validate.ts`) };
}

/** Pure: schema file text in, generated { ts } text out. Deterministic. */
export function generateValidator(name, schemaText = fs.readFileSync(schemaPath(name), 'utf8')) {
  const schema = stripAnnotations(JSON.parse(schemaText));
  const ajv = new Ajv({ allErrors: !FIRST_ERROR_ONLY.includes(name), verbose: false, code: { source: true, esm: true } });
  let code = standaloneCode(ajv, ajv.compile(schema));

  let blanked = 0;
  code = code.replace(/schemaPath:"[^"]*"/g, () => {
    blanked += 1;
    return 'schemaPath:""';
  });
  if (blanked === 0 || /schemaPath:(?!"")/.test(code)) {
    throw new Error(`compile-validators: ${name}: the generated code no longer has literal schemaPath strings only; re-audit the trim`);
  }

  const needed = new Set();
  code = code.replace(/require\("([^"]+)"\)\.default/g, (match, id) => {
    if (!(id in INLINED_HELPERS)) {
      throw new Error(
        `compile-validators: ${name}.schema.json needs the ajv runtime helper "${id}", which this ` +
          'script does not inline. Add it to INLINED_HELPERS (or avoid the keyword).',
      );
    }
    needed.add(id);
    return INLINED_HELPERS[id].match(/function (\w+)/)[1];
  });
  const leftover = code.match(/\brequire\(/);
  if (leftover) throw new Error(`compile-validators: ${name}: unresolved require() left in the output`);

  // ajv ends the module with `export const validate = validateN;export default validateN;`.
  // Replace both with the typed exports below so the handle has a declared type.
  const exportRe = /export const validate = (validate\d+);export default \1;/;
  const exportMatch = code.match(exportRe);
  if (!exportMatch) throw new Error(`compile-validators: ${name}: ajv's export line changed shape; re-audit`);
  const fn = exportMatch[1];
  code = code.replace(exportRe, '');
  // The root schema ajv inlined (the only one carrying `$schema`): exported as data, so a form
  // can read the schema's shape from the chunk that validates it (#611 B, the Workshop's
  // segment form) instead of shipping the JSON a second time. Annotations are stripped above.
  // Only where a reader exists (knip flags an unused export): SCHEMA_EXPORTS.
  const rootMatch = SCHEMA_EXPORTS.has(name) ? code.match(/const (schema\d+) = \{"\$schema"/) : null;
  if (SCHEMA_EXPORTS.has(name) && !rootMatch) {
    throw new Error(`compile-validators: ${name}: no inlined root schema constant; re-audit`);
  }

  const sha = createHash('sha256').update(schemaText).digest('hex').slice(0, 16);
  const helpers = [...needed].map((id) => INLINED_HELPERS[id]).join('\n');
  const ts =
    `// @ts-nocheck\n` +
    `// GENERATED by scripts/compile-validators.mjs from ${name}.schema.json (sha256 ${sha}).\n` +
    `// Do not edit. Regenerate with \`pnpm compile:validators\`; \`pnpm test\` fails if this is stale.\n` +
    `${helpers ? `${helpers}\n` : ''}${code}\n` +
    `export interface SchemaValidationError {\n` +
    `  instancePath: string;\n` +
    `  /** Always "" — stripped from the generated code to save ~25 kB per validator. */\n` +
    `  schemaPath: string;\n` +
    `  keyword: string;\n` +
    `  params: Record<string, unknown>;\n` +
    `  message?: string;\n` +
    `  propertyName?: string;\n` +
    `}\n` +
    `export interface SchemaValidateFunction {\n` +
    `  (data: unknown): boolean;\n` +
    `  errors?: SchemaValidationError[] | null;\n` +
    `}\n` +
    `export const validate: SchemaValidateFunction = ${fn};\n` +
    (rootMatch
      ? `/** The schema \`validate\` was compiled from, annotations stripped (no description / title). */\n` +
        `export const schema: unknown = ${rootMatch[1]};\n`
      : '') +
    `export default validate;\n`;
  return { ts };
}

function main() {
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const name of VALIDATORS) {
    const { ts } = generateValidator(name);
    const out = outputPaths(name);
    for (const [file, text] of [[out.ts, ts]]) {
      const rel = path.relative(REPO_ROOT, file);
      const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      if (check) {
        if (current !== text) {
          stale += 1;
          process.stderr.write(`stale: ${rel}\n`);
        }
      } else if (current !== text) {
        fs.writeFileSync(file, text, 'utf8');
        process.stdout.write(`wrote ${rel} (${text.length} bytes)\n`);
      } else {
        process.stdout.write(`unchanged ${rel}\n`);
      }
    }
  }
  if (check && stale > 0) {
    process.stderr.write('run `pnpm compile:validators` and commit the result\n');
    process.exit(1);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
