import type { NextConfig } from 'next';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';

const CONTENT_NAMED = /^[0-9a-f]{64}\.png$/;
const immutable = [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }];

// One version per folder of public/os and public/portfolio: SHA-256 over the
// names and bytes of the files directly in it, so a changed, added, removed or
// renamed file changes only its own folder's version. Keys are folder paths
// relative to public/, e.g. `os/firmware/10.7.0-32E/models/folder`. Folders
// holding only SHA-256-named files are left out: those are immutable by name.
export function assetFolderVersions(publicRoot = join(process.cwd(), 'public')): Record<string, string> {
  const versions: Record<string, string> = {};
  const visit = (folder: string) => {
    const entries = readdirSync(join(publicRoot, folder), { withFileTypes: true });
    const files = entries.filter(entry => entry.isFile()).map(entry => entry.name).sort();
    if (files.some(file => !CONTENT_NAMED.test(file))) {
      // A content-named file's name already is its SHA-256 (tested), so its name stands for its bytes.
      const digest = createHash('sha256');
      for (const file of files) digest.update(`${file}\0${CONTENT_NAMED.test(file) ? '' : createHash('sha256').update(readFileSync(join(publicRoot, folder, file))).digest('hex')}\n`);
      versions[folder.split(sep).join('/')] = digest.digest('hex').slice(0, 12);
    }
    for (const entry of entries) if (entry.isDirectory()) visit(join(folder, entry.name));
  };
  visit('os'); visit('portfolio');
  return versions;
}

export default function nextConfig(phase: string): NextConfig {
  // Versioned requests are for production builds only: under `next dev` files
  // change beneath a running server, so requests stay plain and revalidated.
  const versions = phase === 'phase-development-server' ? undefined : assetFolderVersions();
  const current = versions ? [...new Set(Object.values(versions))].sort() : [];
  return {
    devIndicators: false, poweredByHeader: false,
    turbopack: { rules: { '*.wgsl': { loaders: ['@vgpu/wgsl/loader-webpack'], as: '*.js' } } },
    // Inlined into src/os/asset-url.ts, which appends ?v=<folder version>.
    env: versions ? { ASSET_VERSIONS: JSON.stringify(versions) } : {},
    // Content-addressed files never change at their URL, so a returning visitor
    // reuses them without a request. Delivered console models carry a content
    // hash in their names (scripts/pack-model.mjs). Firmware textures are named
    // by the SHA-256 of their own bytes, which src/app/immutable-assets.test.ts
    // enforces; without this each of them cost a revalidation round trip.
    // Other public/os and public/portfolio files are immutable only when asked
    // for with ?v=<a version of this build>; the file is the same either way, so
    // without the query (or if a host ignored this rule) they revalidate as before.
    async headers() {
      return [
        { source: '/models/candidates/:file([\\w-]+\\.[0-9a-f]{12}\\.packed\\.glb)', headers: immutable },
        { source: '/os/firmware/:version/textures/:file([0-9a-f]{64}\\.png)', headers: immutable },
        { source: '/os/firmware/:version/packs/launch/textures/:file([0-9a-f]{64}\\.png)', headers: immutable },
        ...(current.length ? [{ source: '/:tree(os|portfolio)/:path*', has: [{ type: 'query' as const, key: 'v', value: `(?:${current.join('|')})` }], headers: immutable }] : []),
      ];
    },
  };
}
