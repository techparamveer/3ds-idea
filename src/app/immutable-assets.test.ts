import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import nextConfig, { assetFolderVersions } from '../../next.config.ts';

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

const immutableRules = async (phase: string) => (await nextConfig(phase).headers!())
  .filter(rule => rule.headers.some(header => header.key === 'Cache-Control' && header.value.includes('immutable')));

test('next.config.ts marks only content-named firmware textures immutable', async () => {
  const rules = await nextConfig('phase-production-build').headers!();
  const immutable = rules.filter(rule => rule.headers.some(header => header.key === 'Cache-Control' && header.value.includes('immutable')));
  const firmwareRules = immutable.filter(rule => rule.source.startsWith('/os/firmware/'));
  assert.deepEqual(firmwareRules.map(rule => rule.source), [
    '/os/firmware/:version/textures/:file([0-9a-f]{64}\\.png)',
    '/os/firmware/:version/packs/launch/textures/:file([0-9a-f]{64}\\.png)',
  ]);
});

// Every other file in public/os and public/portfolio is immutable only when
// requested with ?v=<its folder's version in this build>; see src/os/asset-url.ts.
test('versioned requests name the content of each folder in this build', async () => {
  const versions = assetFolderVersions(publicRoot);
  assert.ok(Object.keys(versions).length > 50, 'expected one version per asset folder');
  for (const [folder, version] of Object.entries(versions)) {
    assert.match(folder, /^(os|portfolio)(\/|$)/);
    assert.match(version, /^[0-9a-f]{12}$/);
  }
  const config = nextConfig('phase-production-build');
  assert.deepEqual(JSON.parse((config.env as Record<string, string>).ASSET_VERSIONS), versions);
  const versioned = (await immutableRules('phase-production-build')).filter(rule => rule.has);
  assert.equal(versioned.length, 1);
  assert.equal(versioned[0].source, '/:tree(os|portfolio)/:path*');
  assert.deepEqual(versioned[0].has, [{ type: 'query', key: 'v', value: `(?:${[...new Set(Object.values(versions))].sort().join('|')})` }]);
  assert.equal(config.rewrites, undefined, 'files stay at their own path; no rewrite');
});

test('only a current version selects the immutable policy', async () => {
  const [rule] = (await immutableRules('phase-production-build')).filter(rule => rule.has);
  const matches = (value: string) => new RegExp(`^${rule.has![0].value}$`).test(value);
  const current = Object.values(assetFolderVersions(publicRoot));
  assert.ok(current.every(matches));
  assert.ok(!matches('000000000000') && !matches(`${current[0]}0`) && !matches(`x${current[0]}`) && !matches(''));
});

test('next dev keeps plain, revalidated requests', async () => {
  const config = nextConfig('phase-development-server');
  assert.deepEqual(config.env, {});
  assert.deepEqual((await immutableRules('phase-development-server')).filter(rule => rule.has), []);
});

test('one changed byte or added file changes only its own folder version', () => {
  const root = mkdtempSync(join(tmpdir(), 'asset-version-'));
  try {
    cpSync(join(publicRoot, 'portfolio'), join(root, 'portfolio'), { recursive: true });
    cpSync(join(publicRoot, 'os'), join(root, 'os'), { recursive: true, filter: source => !/firmware/.test(relative(join(publicRoot, 'os'), source)) });
    const before = assetFolderVersions(root);
    const file = join(root, 'portfolio/hack-ldn-2025/atlas.png'), bytes = readFileSync(file);
    bytes[bytes.length - 1] ^= 1; writeFileSync(file, bytes);
    const changed = assetFolderVersions(root);
    assert.deepEqual(Object.keys(changed).filter(folder => changed[folder] !== before[folder]), ['portfolio/hack-ldn-2025']);
    writeFileSync(join(root, 'os/new.txt'), '');
    const added = assetFolderVersions(root);
    assert.deepEqual(Object.keys(added).filter(folder => added[folder] !== changed[folder]), ['os']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('assetUrl appends the folder version, and nothing else changes', async () => {
  const plain = await import('../os/asset-url.ts');
  const manifest = new URL('http://localhost/os/firmware/10.7.0-32E/manifest.json');
  assert.equal(plain.assetUrl('/os/firmware/10.7.0-32E/manifest.json'), '/os/firmware/10.7.0-32E/manifest.json');
  assert.equal(plain.assetUrl(manifest), manifest, 'unversioned input is returned as is');
  process.env.ASSET_VERSIONS = JSON.stringify({ 'os/firmware/10.7.0-32E': 'aaaaaaaaaaaa', 'os/firmware/10.7.0-32E/packs/home': 'bbbbbbbbbbbb', portfolio: 'cccccccccccc' });
  try {
    const specifier = '../os/asset-url.ts?versioned';
    const { assetUrl } = await import(specifier) as typeof import('../os/asset-url.ts');
    assert.equal(assetUrl('/os/firmware/10.7.0-32E/manifest.json'), '/os/firmware/10.7.0-32E/manifest.json?v=aaaaaaaaaaaa');
    assert.equal(assetUrl(manifest), 'http://localhost/os/firmware/10.7.0-32E/manifest.json?v=aaaaaaaaaaaa');
    // Children resolved against a manifest get their own folder's version.
    assert.equal(assetUrl(new URL('packs/home/hud.json', manifest)), 'http://localhost/os/firmware/10.7.0-32E/packs/home/hud.json?v=bbbbbbbbbbbb');
    const texture = new URL(`textures/${'d'.repeat(64)}.png`, manifest);
    assert.equal(assetUrl(texture), texture, 'content-named textures stay plain and cached across deploys');
    assert.equal(assetUrl('/portfolio/hackuk.png'), '/portfolio/hackuk.png?v=cccccccccccc');
    for (const other of ['/portfolio/unknown/x.png', '/models/candidates/x.glb', '/api/verification/lcd-capture', 'https://example.com/os/x.png', 'blob:http://localhost/1', '/os/firmware/10.7.0-32E/manifest.json?v=x'])
      assert.equal(assetUrl(other), other);
  } finally { delete process.env.ASSET_VERSIONS; }
});

// A request that skips assetUrl() still works, but is revalidated on every visit.
test('fetch, Image and FontFace requests go through assetUrl()', () => {
  const src = new URL('../', import.meta.url).pathname, misses: string[] = [];
  const allowed = /\/api\/verification|src=''|src=objectUrl|\.src=next\.src|fetchAsset = |fetch\?: typeof fetch/;
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file) || /\.test\.ts$/.test(file) || file.endsWith('asset-url.ts') || file.endsWith('dsp.ts')) continue;
    readFileSync(join(src, file), 'utf8').split('\n').forEach((line, index) => {
      for (const match of line.matchAll(/\b(?:fetch|fetchAsset)\(|\.src ?= ?|new FontFace\([^,]+, ?/g)) {
        const rest = line.slice(match.index! + match[0].length);
        if (!/^`?(?:url\(\$\{)?assetUrl\(/.test(rest) && !allowed.test(line.slice(match.index!, match.index! + 60))) misses.push(`${file}:${index + 1}: ${line.slice(match.index!, match.index! + 50)}`);
      }
    });
  }
  assert.deepEqual(misses, [], 'wrap these requests in assetUrl() from src/os/asset-url.ts so returning visitors reuse them');
});
