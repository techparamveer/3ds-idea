// Content-versioned URLs for the files in public/os and public/portfolio.
//
// A production build hashes each of those trees (next.config.ts) and inlines
// the hash here. `assetUrl('/os/x.png')` then becomes `/v/<hash>/os/x.png`,
// which next.config.ts rewrites back to `/os/x.png` and serves as immutable,
// so a returning visitor reuses it without a revalidation round trip. Any
// change to any file in the tree changes the hash and so every URL in it.
// URLs resolved relative to a versioned manifest inherit the prefix.
//
// Without an inlined hash (next dev, node tests) paths are returned unchanged
// and keep the default revalidating cache policy. The bytes are never altered.
const versions: Readonly<Record<string, string | undefined>> = {
  os: process.env.ASSET_VERSION_OS,
  portfolio: process.env.ASSET_VERSION_PORTFOLIO,
};

export function assetUrl(path: string): string {
  const tree = /^\/(os|portfolio)\//.exec(path)?.[1];
  const version = tree ? versions[tree] : undefined;
  return version ? `/v/${version}${path}` : path;
}
