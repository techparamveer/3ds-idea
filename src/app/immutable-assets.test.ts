import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import config from '../../next.config.ts';

// next.config.ts serves these folders' `<sha256>.png` files as immutable: a
// browser keeps them for a year without asking again. That is only safe while
// each name is the SHA-256 of the file's own bytes, so changed content always
// arrives at a new URL.
const publicRoot = new URL('../../public/', import.meta.url).pathname;
const firmware = join(publicRoot, 'os/firmware');
const CONTENT_NAME = /^([0-9a-f]{64})\.png$/;

function immutableFolders() {
  return readdirSync(firmware).flatMap(version => ['textures', 'packs/launch/textures'].map(folder => join(firmware, version, folder)));
}

test('immutable firmware textures are named by the SHA-256 of their bytes', () => {
  let checked = 0;
  for (const folder of immutableFolders()) {
    let names: string[];
    try { names = readdirSync(folder); } catch { continue; }
    for (const name of names) {
      const match = CONTENT_NAME.exec(name);
      if (!match) continue;
      const digest = createHash('sha256').update(readFileSync(join(folder, name))).digest('hex');
      assert.equal(digest, match[1], `${join(folder, name)} is served immutable but its bytes hash to ${digest}. Rename it to ${digest}.png and update its references, or it stays stale in returning visitors' caches.`);
      checked++;
    }
  }
  assert.ok(checked > 1000, `expected the firmware texture set, found ${checked} content-named files`);
});

test('next.config.ts marks only content-named firmware textures immutable', async () => {
  const rules = await config.headers!();
  const immutable = rules.filter(rule => rule.headers.some(header => header.key === 'Cache-Control' && header.value.includes('immutable')));
  const firmwareRules = immutable.filter(rule => rule.source.startsWith('/os/firmware/'));
  assert.deepEqual(firmwareRules.map(rule => rule.source), [
    '/os/firmware/:version/textures/:file([0-9a-f]{64}\\.png)',
    '/os/firmware/:version/packs/launch/textures/:file([0-9a-f]{64}\\.png)',
  ]);
});
