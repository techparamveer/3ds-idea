import type { NextConfig } from 'next';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

const immutable = [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }];

// SHA-256 over every file's path and bytes in public/<tree>: a change to any
// byte, or an added, removed or renamed file, gives a new version.
export function assetTreeVersion(tree: 'os' | 'portfolio', publicRoot = join(process.cwd(), 'public')): string {
  const top = join(publicRoot, tree), digest = createHash('sha256');
  const files = readdirSync(top, { recursive: true, encoding: 'utf8' }).filter(file => statSync(join(top, file)).isFile()).map(file => file.split(sep).join('/')).sort();
  for (const file of files) digest.update(`${file}\0${createHash('sha256').update(readFileSync(join(top, file))).digest('hex')}\n`);
  return digest.digest('hex').slice(0, 16);
}

export default function nextConfig(phase: string): NextConfig {
  // Versioned asset URLs are for production builds only: under `next dev`
  // files change beneath a running server, so URLs stay plain and revalidated.
  const versioned = phase !== 'phase-development-server';
  const os = versioned ? assetTreeVersion('os') : undefined;
  const portfolio = versioned ? assetTreeVersion('portfolio') : undefined;
  return {
    devIndicators: false, poweredByHeader: false,
    turbopack: { rules: { '*.wgsl': { loaders: ['@vgpu/wgsl/loader-webpack'], as: '*.js' } } },
    // Inlined into src/os/asset-url.ts, which turns /os/... and /portfolio/...
    // into /v/<version>/os/... and /v/<version>/portfolio/...
    env: os && portfolio ? { ASSET_VERSION_OS: os, ASSET_VERSION_PORTFOLIO: portfolio } : {},
    // Every /v/<version>/ prefix serves the plain public file, so a page from an
    // older build keeps working as before (revalidated, current bytes). Only the
    // version of the tree this build serves is marked immutable below.
    async rewrites() {
      return [
        { source: '/v/:version([0-9a-f]{16})/os/:path*', destination: '/os/:path*' },
        { source: '/v/:version([0-9a-f]{16})/portfolio/:path*', destination: '/portfolio/:path*' },
      ];
    },
    // Content-addressed files never change at their URL, so a returning visitor
    // reuses them without a request. Delivered console models carry a content
    // hash in their names (scripts/pack-model.mjs). Firmware textures are named
    // by the SHA-256 of their own bytes, which src/app/immutable-assets.test.ts
    // enforces; without this each of them cost a revalidation round trip. The
    // /v/<version>/ prefixes name the hash of the whole tree they serve.
    async headers() {
      return [
        { source: '/models/candidates/:file([\\w-]+\\.[0-9a-f]{12}\\.packed\\.glb)', headers: immutable },
        { source: '/os/firmware/:version/textures/:file([0-9a-f]{64}\\.png)', headers: immutable },
        { source: '/os/firmware/:version/packs/launch/textures/:file([0-9a-f]{64}\\.png)', headers: immutable },
        ...(os ? [{ source: `/v/${os}/os/:path*`, headers: immutable }] : []),
        ...(portfolio ? [{ source: `/v/${portfolio}/portfolio/:path*`, headers: immutable }] : []),
      ];
    },
  };
}
