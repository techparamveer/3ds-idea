import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import nextConfig, { assetTreeVersion } from '../../next.config.ts';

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

const immutableSources = async (phase: string) => (await nextConfig(phase).headers!())
  .filter(rule => rule.headers.some(header => header.key === 'Cache-Control' && header.value.includes('immutable')))
  .map(rule => rule.source);

test('next.config.ts marks only content-named firmware textures immutable', async () => {
  const rules = await nextConfig('phase-production-build').headers!();
  const immutable = rules.filter(rule => rule.headers.some(header => header.key === 'Cache-Control' && header.value.includes('immutable')));
  const firmwareRules = immutable.filter(rule => rule.source.startsWith('/os/firmware/'));
  assert.deepEqual(firmwareRules.map(rule => rule.source), [
    '/os/firmware/:version/textures/:file([0-9a-f]{64}\\.png)',
    '/os/firmware/:version/packs/launch/textures/:file([0-9a-f]{64}\\.png)',
  ]);
});

// Every other file in public/os and public/portfolio is served immutable only
// under /v/<version>/, where <version> hashes the whole tree as it is built.
test('versioned asset prefixes name the hash of the tree they serve', async () => {
  const os = assetTreeVersion('os', publicRoot), portfolio = assetTreeVersion('portfolio', publicRoot);
  assert.match(os, /^[0-9a-f]{16}$/);
  const config = nextConfig('phase-production-build');
  assert.deepEqual(config.env, { ASSET_VERSION_OS: os, ASSET_VERSION_PORTFOLIO: portfolio });
  const sources = await immutableSources('phase-production-build');
  assert.deepEqual(sources.filter(source => source.startsWith('/v/')), [`/v/${os}/os/:path*`, `/v/${portfolio}/portfolio/:path*`]);
  const rewrites = await config.rewrites!();
  assert.deepEqual(Array.isArray(rewrites) ? rewrites.map(rule => [rule.source, rule.destination]) : rewrites, [
    ['/v/:version([0-9a-f]{16})/os/:path*', '/os/:path*'],
    ['/v/:version([0-9a-f]{16})/portfolio/:path*', '/portfolio/:path*'],
  ]);
});

test('next dev keeps plain, revalidated asset URLs', async () => {
  const config = nextConfig('phase-development-server');
  assert.deepEqual(config.env, {});
  assert.deepEqual((await immutableSources('phase-development-server')).filter(source => source.startsWith('/v/')), []);
});

test('changing one byte, adding or renaming a file changes the tree version', () => {
  const root = mkdtempSync(join(tmpdir(), 'asset-version-'));
  try {
    cpSync(join(publicRoot, 'portfolio'), join(root, 'portfolio'), { recursive: true });
    const before = assetTreeVersion('portfolio', root);
    assert.equal(assetTreeVersion('portfolio', root), before);
    const file = join(root, 'portfolio/hackuk.png'), bytes = readFileSync(file);
    bytes[bytes.length - 1] ^= 1; writeFileSync(file, bytes);
    const changed = assetTreeVersion('portfolio', root);
    assert.notEqual(changed, before);
    writeFileSync(join(root, 'portfolio/new.txt'), '');
    assert.notEqual(assetTreeVersion('portfolio', root), changed);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('assetUrl prefixes only os and portfolio paths, and only with a version', async () => {
  const plain = await import('../os/asset-url.ts');
  assert.equal(plain.assetUrl('/os/firmware/10.7.0-32E/manifest.json'), '/os/firmware/10.7.0-32E/manifest.json');
  process.env.ASSET_VERSION_OS = '0123456789abcdef'; process.env.ASSET_VERSION_PORTFOLIO = 'fedcba9876543210';
  try {
    const specifier = '../os/asset-url.ts?versioned';
    const versioned = await import(specifier) as typeof import('../os/asset-url.ts');
    assert.equal(versioned.assetUrl('/os/firmware/10.7.0-32E/manifest.json'), '/v/0123456789abcdef/os/firmware/10.7.0-32E/manifest.json');
    assert.equal(versioned.assetUrl('/portfolio/hackuk.png'), '/v/fedcba9876543210/portfolio/hackuk.png');
    assert.equal(versioned.assetUrl('/models/candidates/x.glb'), '/models/candidates/x.glb');
    assert.equal(new URL('packs/home/hud.json', new URL(versioned.assetUrl('/os/firmware/10.7.0-32E/manifest.json'), 'http://h/')).pathname, '/v/0123456789abcdef/os/firmware/10.7.0-32E/packs/home/hud.json');
  } finally { delete process.env.ASSET_VERSION_OS; delete process.env.ASSET_VERSION_PORTFOLIO; }
});

// A literal that skips assetUrl() still works, but is revalidated on every visit.
test('source asset URLs under /os/ and /portfolio/ go through assetUrl()', () => {
  const src = new URL('../', import.meta.url).pathname, misses: string[] = [];
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file) || /\.test\.ts$/.test(file) || file.endsWith('asset-url.ts')) continue;
    readFileSync(join(src, file), 'utf8').split('\n').forEach((line, index) => {
      for (const match of line.matchAll(/['"`(]\/(os|portfolio)\//g)) if (!line.slice(0, match.index).includes('assetUrl(')) misses.push(`${relative(src, join(src, file))}:${index + 1}`);
    });
  }
  assert.deepEqual(misses, [], 'wrap these public asset URLs in assetUrl() from src/os/asset-url.ts so returning visitors reuse them');
});
