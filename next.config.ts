import type { NextConfig } from 'next';
const config: NextConfig = {
  devIndicators: false, poweredByHeader: false,
  turbopack: { rules: { '*.wgsl': { loaders: ['@vgpu/wgsl/loader-webpack'], as: '*.js' } } },
  // Content-addressed files never change at their URL, so a returning visitor
  // reuses them without a request. Delivered console models carry a content
  // hash in their names (scripts/pack-model.mjs). Firmware textures are named
  // by the SHA-256 of their own bytes, which src/app/immutable-assets.test.ts
  // enforces; without this each of them cost a revalidation round trip.
  async headers() {
    const immutable = [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }];
    return [
      { source: '/models/candidates/:file([\\w-]+\\.[0-9a-f]{12}\\.packed\\.glb)', headers: immutable },
      { source: '/os/firmware/:version/textures/:file([0-9a-f]{64}\\.png)', headers: immutable },
      { source: '/os/firmware/:version/packs/launch/textures/:file([0-9a-f]{64}\\.png)', headers: immutable },
    ];
  },
};
export default config;
