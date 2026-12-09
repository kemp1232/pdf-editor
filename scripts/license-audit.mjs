// License audit (no dependencies). Two parts, and the script exits with status 1 when either
// finds something outside the allowlist:
//
// 1. Production npm dependencies: walks the installed tree from package.json
//    `dependencies` (following each package's dependencies, optionalDependencies and
//    peerDependencies with Node's resolution rules) and reads the `license` field of every
//    installed package.json.
// 2. Shipped static assets: every file under public/ must be covered by a known asset
//    licence, and no licence text there may be GPL / AGPL / LGPL.
//
// Usage: node scripts/license-audit.mjs [--json]
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** SPDX expressions allowed for production dependencies. */
const ALLOWED_PACKAGE_LICENSES = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD', // tslib (accepted exception)
  'Zlib',
  'MIT AND Zlib', // pako (accepted exception)
  '(MIT AND Zlib)',
  'OFL-1.1',
]);

/**
 * Shipped asset groups under public/: path pattern (relative to public/, forward slashes),
 * the licence of those files and the licence text shipped with them (if any).
 */
const ASSET_GROUPS = [
  {
    pattern: /^fonts\/Liberation(Sans|Serif|Mono)-[A-Za-z]+\.ttf$/,
    name: 'Liberation fonts 2.1.5',
    license: 'OFL-1.1',
    text: 'fonts/OFL.txt',
  },
  { pattern: /^fonts\/OFL\.txt$/, name: 'Liberation licence text', license: 'OFL-1.1' },
  { pattern: /^pdfjs\/LICENSE$/, name: 'PDF.js licence text', license: 'Apache-2.0' },
  {
    pattern: /^pdfjs\/cmaps\/[^/]+\.bcmap$/,
    name: 'Adobe CMaps (packed by PDF.js)',
    license: 'BSD-3-Clause',
    text: 'pdfjs/cmaps/LICENSE',
  },
  { pattern: /^pdfjs\/cmaps\/LICENSE$/, name: 'Adobe CMaps licence text', license: 'BSD-3-Clause' },
  {
    pattern: /^pdfjs\/standard_fonts\/Foxit[A-Za-z]+\.pfb$/,
    name: 'Foxit standard fonts (PDFium)',
    license: 'BSD-3-Clause',
    text: 'pdfjs/standard_fonts/LICENSE_FOXIT',
  },
  {
    pattern: /^pdfjs\/standard_fonts\/LICENSE_FOXIT$/,
    name: 'Foxit licence text',
    license: 'BSD-3-Clause',
  },
  {
    pattern: /^pdfjs\/wasm\/(jbig2\.wasm|jbig2_nowasm_fallback\.js)$/,
    name: 'JBIG2 decoder (PDFium, built by PDF.js)',
    license: 'BSD-3-Clause AND Apache-2.0',
    text: 'pdfjs/wasm/LICENSE_JBIG2',
  },
  {
    pattern: /^pdfjs\/wasm\/(openjpeg\.wasm|openjpeg_nowasm_fallback\.js)$/,
    name: 'OpenJPEG decoder (built by PDF.js)',
    license: 'BSD-2-Clause',
    text: 'pdfjs/wasm/LICENSE_OPENJPEG',
  },
  {
    pattern: /^pdfjs\/wasm\/qcms_bg\.wasm$/,
    name: 'qcms colour management (built by PDF.js)',
    license: 'MIT',
    text: 'pdfjs/wasm/LICENSE_QCMS',
  },
  {
    pattern: /^pdfjs\/wasm\/LICENSE_(JBIG2|PDFJS_JBIG2)$/,
    name: 'JBIG2 licence texts',
    license: 'BSD-3-Clause AND Apache-2.0',
  },
  {
    pattern: /^pdfjs\/wasm\/LICENSE_(OPENJPEG|PDFJS_OPENJPEG)$/,
    name: 'OpenJPEG licence texts',
    license: 'BSD-2-Clause',
  },
  {
    pattern: /^pdfjs\/wasm\/LICENSE_(QCMS|PDFJS_QCMS)$/,
    name: 'qcms licence texts',
    license: 'MIT',
  },
  {
    pattern: /^pdfjs\/iccs\/[^/]+\.icc$/,
    name: 'ICC profile',
    license: 'CC0-1.0',
    text: 'pdfjs/iccs/LICENSE',
  },
  { pattern: /^pdfjs\/iccs\/LICENSE$/, name: 'ICC profile licence text', license: 'CC0-1.0' },
];

/** Licences allowed for shipped assets (CC0 is a public-domain dedication). */
const ALLOWED_ASSET_LICENSES = new Set([
  ...ALLOWED_PACKAGE_LICENSES,
  'BSD-3-Clause AND Apache-2.0',
  'CC0-1.0',
]);

const COPYLEFT = /GNU (Affero |Lesser )?General Public License|\bA?GPL-?[23]|\bLGPL/;

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function licenseOf(pkg) {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license && typeof pkg.license.type === 'string') return pkg.license.type;
  if (Array.isArray(pkg.licenses)) {
    const types = pkg.licenses.map((l) => (typeof l === 'string' ? l : l.type)).filter(Boolean);
    if (types.length > 0) return types.length === 1 ? types[0] : `(${types.join(' OR ')})`;
  }
  return 'UNKNOWN';
}

/** Node resolution: <dir>/node_modules/<name>, then the parent directories up to the root. */
function resolvePackage(fromDir, name) {
  let dir = fromDir;
  for (;;) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    if (dir === root) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function auditPackages() {
  const rootPkg = readJson(join(root, 'package.json'));
  const found = new Map(); // dir -> { name, version, license, requiredBy }
  const missing = [];
  const queue = Object.keys(rootPkg.dependencies ?? {}).map((name) => ({
    name,
    from: root,
    by: rootPkg.name,
    optional: false,
  }));
  while (queue.length > 0) {
    const { name, from, by, optional } = queue.shift();
    const dir = resolvePackage(from, name);
    if (!dir) {
      if (!optional) missing.push(`${name} (required by ${by})`);
      continue;
    }
    if (found.has(dir)) continue;
    const pkg = readJson(join(dir, 'package.json'));
    found.set(dir, {
      name: pkg.name ?? name,
      version: pkg.version ?? '?',
      license: licenseOf(pkg),
      requiredBy: by,
    });
    const id = `${pkg.name}@${pkg.version}`;
    for (const dep of Object.keys(pkg.dependencies ?? {}))
      queue.push({ name: dep, from: dir, by: id, optional: false });
    for (const dep of Object.keys(pkg.optionalDependencies ?? {}))
      queue.push({ name: dep, from: dir, by: id, optional: true });
    for (const dep of Object.keys(pkg.peerDependencies ?? {})) {
      const meta = pkg.peerDependenciesMeta?.[dep];
      queue.push({ name: dep, from: dir, by: id, optional: Boolean(meta?.optional) });
    }
  }
  const packages = [...found.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
  const rejected = packages.filter((p) => !ALLOWED_PACKAGE_LICENSES.has(p.license));
  return { packages, rejected, missing };
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

function auditAssets() {
  const publicDir = join(root, 'public');
  const files = walk(publicDir).map((path) => relative(publicDir, path).split(sep).join('/'));
  const groups = new Map();
  const uncovered = [];
  const copyleft = [];
  for (const file of files) {
    if (
      /LICEN[CS]E|OFL\.txt$/i.test(file) &&
      COPYLEFT.test(readFileSync(join(publicDir, file), 'utf8'))
    ) {
      copyleft.push(file);
    }
    const group = ASSET_GROUPS.find((g) => g.pattern.test(file));
    if (!group) {
      uncovered.push(file);
      continue;
    }
    const entry = groups.get(group) ?? { group, files: 0 };
    entry.files += 1;
    groups.set(group, entry);
  }
  const textsMissing = [...groups.values()]
    .map(({ group }) => group.text)
    .filter((text) => text && !files.includes(text));
  const rejected = [...groups.values()].filter(
    ({ group }) => !ALLOWED_ASSET_LICENSES.has(group.license),
  );
  return {
    files: files.length,
    groups: [...groups.values()],
    uncovered,
    copyleft,
    textsMissing,
    rejected,
  };
}

if (!existsSync(join(root, 'public', 'pdfjs'))) {
  console.error(
    'license-audit: public/pdfjs is missing; run `node scripts/copy-pdfjs-assets.mjs` first.',
  );
  process.exit(1);
}

const packages = auditPackages();
const assets = auditAssets();

if (process.argv.includes('--json')) {
  console.log(
    JSON.stringify(
      {
        packages,
        assets: {
          ...assets,
          groups: assets.groups.map(({ group, files }) => ({
            name: group.name,
            license: group.license,
            files,
          })),
        },
      },
      null,
      2,
    ),
  );
} else {
  const counts = new Map();
  for (const p of packages.packages) counts.set(p.license, (counts.get(p.license) ?? 0) + 1);
  console.log(`Production dependencies: ${packages.packages.length} packages`);
  for (const [license, count] of [...counts].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${license.padEnd(16)} ${count}`);
  }
  const exceptions = packages.packages.filter(
    (p) => !['MIT', 'Apache-2.0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause'].includes(p.license),
  );
  for (const p of exceptions)
    console.log(`  note: ${p.name}@${p.version} is ${p.license} (required by ${p.requiredBy})`);
  console.log(`Shipped assets under public/: ${assets.files} files`);
  for (const { group, files } of assets.groups) {
    console.log(
      `  ${group.license.padEnd(28)} ${String(files).padStart(4)}  ${group.name}${group.note ? ` (${group.note})` : ''}`,
    );
  }
}

const failures = [
  ...packages.rejected.map(
    (p) =>
      `package ${p.name}@${p.version}: licence "${p.license}" is not allowed (required by ${p.requiredBy})`,
  ),
  ...packages.missing.map((m) => `package ${m} is not installed`),
  ...assets.uncovered.map((f) => `asset public/${f} has no known licence`),
  ...assets.copyleft.map((f) => `asset licence public/${f} is a GPL-family licence`),
  ...assets.textsMissing.map((f) => `asset licence text public/${f} is missing`),
  ...assets.rejected.map(
    ({ group }) => `assets "${group.name}": licence "${group.license}" is not allowed`,
  ),
];
if (failures.length > 0) {
  for (const failure of failures) console.error(`license-audit: ${failure}`);
  process.exit(1);
}
console.log('license-audit: OK');
