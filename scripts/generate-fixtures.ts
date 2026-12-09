/**
 * Writes the synthetic PDF fixtures to tests/fixtures (or to the directory given as
 * the first argument). Output is deterministic: running it twice gives identical bytes.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildFixtures } from './fixtures/build-fixtures';

const root = resolve(import.meta.dirname, '..');
const outDir = resolve(process.argv[2] ?? join(root, 'tests', 'fixtures'));
const fontBytes = new Uint8Array(
  readFileSync(join(root, 'public', 'fonts', 'LiberationSans-Regular.ttf')),
);

const fixtures = await buildFixtures(fontBytes);
mkdirSync(outDir, { recursive: true });
for (const [name, bytes] of Object.entries(fixtures)) {
  writeFileSync(join(outDir, name), bytes);
}
console.log(`Wrote ${Object.keys(fixtures).length} fixtures to ${outDir}`);
