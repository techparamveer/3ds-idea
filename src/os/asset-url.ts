// Content-versioned requests for the files in public/os and public/portfolio.
//
// A production build hashes every folder there (next.config.ts: its file
// names and bytes) and inlines the folder -> hash map here. assetUrl() is
// applied where a request is made (fetch, Image.src, FontFace) and appends
// `?v=<hash of that file's folder>`. next.config.ts serves a request whose
// `v` is a current folder hash as immutable, so a returning visitor reuses it
// without a revalidation round trip. The file is always served at its normal
// path; the query only selects the cache policy. A change to a file changes
// only its own folder's hash.
//
// Files named by the SHA-256 of their bytes (`<64 hex>.png`) are left plain:
// they are immutable by name and stay cached across deploys. Without an
// inlined map (next dev, node tests) the input is returned unchanged.
const versions: Readonly<Record<string, string>> = JSON.parse(process.env.ASSET_VERSIONS || '{}');
const CONTENT_NAMED = /\/[0-9a-f]{64}\.png$/;

export function assetUrl<T extends string | URL>(input: T): T | string {
  const text = String(input);
  if (!/^(?:\/|https?:)/.test(text)) return input;
  const origin = typeof location === 'undefined' ? 'http://localhost' : location.origin;
  const url = new URL(text, origin);
  if (url.origin !== origin || url.searchParams.has('v') || CONTENT_NAMED.test(url.pathname)) return input;
  const path = decodeURIComponent(url.pathname);
  const version = versions[path.slice(1, path.lastIndexOf('/'))];
  if (!version || !/^\/(?:os|portfolio)\//.test(path)) return input;
  url.searchParams.set('v', version);
  return text.startsWith('/') ? url.pathname + url.search + url.hash : url.href;
}
