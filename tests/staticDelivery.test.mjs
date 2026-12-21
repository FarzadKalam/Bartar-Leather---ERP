// node tests/staticDelivery.test.mjs <distDir> — raw JS only, not compressed transfer sizes.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dist = process.argv[2] || 'dist';
const assets = join(dist, 'assets');
const entry = readFileSync(join(dist, 'index.html'), 'utf8').match(/<script\b[^>]*\bsrc=["']\/?assets\/([\w.-]+\.js)["']/)?.[1];
assert.ok(entry, 'No Vite entry in index.html');
const files = readdirSync(assets).filter(file => file.endsWith('.js'));
const source = new Map(files.map(file => [file, readFileSync(join(assets, file), 'utf8')]));

function chunk(name) {
  const found = files.filter(file => file.startsWith(name + '-'));
  assert.equal(found.length, 1, 'Expected one chunk for ' + name);
  return found[0];
}

// Follow emitted static imports and re-exports, ignoring import() and Vite's preload lookup tables.
function route(label, ...roots) {
  const seen = new Set([entry, ...roots.map(chunk)]);
  let bytes = 0;
  for (const file of seen) {
    const code = source.get(file);
    assert.ok(code, 'Missing build asset ' + file);
    bytes += Buffer.byteLength(code);
    for (const [, dep] of code.matchAll(/\b(?:import|from)\s*["']\.\/([\w.-]+\.js)["']/g)) seen.add(dep);
  }
  console.log(label, bytes, 'raw JS bytes in', seen.size, 'chunks');
  return seen;
}

const worker = route('/work', 'WorkerPortal');
const shell = ['AuthenticatedApp', 'CompanionOperationLayout'];
const wizard = route('companion wizard', ...shell, 'ProductionGroupOrderWizard');
const desktop = route('desktop shell', ...shell, 'Layout');
const stages = chunk('ProductionStagesField');
const scanner = files.filter(file => source.get(file).includes('ZXing') && source.get(file).includes('Html5Qrcode'));
assert.ok(scanner.length, 'Could not identify the QR decoder in the build');
for (const file of scanner) {
  assert.ok(!worker.has(file) && !wizard.has(file) && !desktop.has(file), 'QR decoder must load only on demand: ' + file);
}
// The wizard uses the stage editor directly. Notifications and the worker inbox should not preload it.
assert.ok(!worker.has(stages) && !desktop.has(stages), 'Production notification details loaded before being opened');
assert.ok(!wizard.has(chunk('Layout')) && !worker.has(chunk('AuthenticatedApp')), 'Companion loaded the desktop shell');
console.log('PASS deferred QR decoder and production notification details');
