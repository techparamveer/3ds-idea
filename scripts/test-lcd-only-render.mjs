#!/usr/bin/env node
// GPU behaviour test for the LCD-only redraw (src/scene/lcd-only-render.ts).
//
// In headless Chromium, a small console-like scene is drawn on an on-page
// canvas with antialias and preserveDrawingBuffer, like console-scene.ts. It
// has lights, a shadow-casting key light, a transparent ShadowMaterial floor,
// an occluder over part of a slanted LCD display (MSAA edges) and a second
// display. The real owner modules render it. Between steps the page yields to
// requestAnimationFrame, so every frame is presented before the next is drawn.
//  - exact: after full renders, several frames redraw only the displays with
//    new LCD content; the result must equal a full render, pixel for pixel;
//  - not vacuous: the display pixels did change between those frames;
//  - detects: a non-LCD material change drawn LCD-only must differ from a full
//    render (what the diagnostics and the one-time self-test rely on);
//  - gates: a display below the floor plane, or any other transparent mesh,
//    makes exact() false.
//
// Usage: node scripts/test-lcd-only-render.mjs [--chromium PATH]
import { createServer } from 'node:http';
import { access, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpSession, launchChromium } from './perf/cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = args.indexOf('--chromium');
const chromium = (flag >= 0 ? args[flag + 1] : undefined) ?? process.env.CHROMIUM ?? await findChromium();
if (!chromium) { console.error('test-lcd-only-render: no Chromium found. Pass --chromium PATH or set CHROMIUM.'); process.exit(2); }

async function findChromium() {
  const bin = 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
  for (const cache of [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), 'Library/Caches/ms-playwright')].filter(Boolean)) {
    const builds = (await readdir(cache).catch(() => [])).filter(name => /^chromium-\d+$/.test(name)).sort((a, b) => b.split('-')[1] - a.split('-')[1]);
    for (const build of builds) for (const arch of ['chrome-mac-arm64', 'chrome-mac'])
      if (await access(join(cache, build, arch, bin)).then(() => true, () => false)) return join(cache, build, arch, bin);
  }
  const system = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  return await access(system).then(() => system, () => undefined);
}

const ts = createRequire(join(root, 'package.json'))('typescript');
const transpile = async file => ts.transpileModule(await readFile(join(root, file), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const modules = { '/lcd-display.js': await transpile('src/scene/lcd-display.ts'), '/lcd-only-render.js': await transpile('src/scene/lcd-only-render.ts') };

const page = /* html */`<!doctype html><body style="margin:0"><script>addEventListener('error', e => { window.ready ??= 'page error: ' + e.message; });</script>
<script type="importmap">{"imports":{"three":"/three/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
import { createLcdDisplayMaterial, createLcdDisplayTexture, uploadLcdDisplaysBeforeRender } from '/lcd-display.js';
import { compareLcdOnlyRender, createLcdOnlyRender } from '/lcd-only-render.js';
const frame = () => new Promise(resolve => { requestAnimationFrame(() => resolve()); setTimeout(resolve, 100); });
let renderer;
try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); } catch (error) { window.ready = 'WebGL2 unavailable: ' + error.message; }
if (renderer) {
  renderer.setPixelRatio(1); renderer.setSize(640, 480); renderer.setClearColor(0xeae8e4, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true; renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = true;
  document.body.appendChild(renderer.domElement);
}
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(33, 640 / 480, .01, 100);
camera.position.set(.08, 2.45, 2.65); camera.lookAt(0, .28, -.15);
scene.add(new THREE.HemisphereLight(0xf5f7ff, 0xaaa59e, .45));
const key = new THREE.DirectionalLight(0xf7f9ff, 2.3); key.position.set(-2, 4, 3); key.castShadow = true; scene.add(key);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.ShadowMaterial({ color: 0x625d55, opacity: .16 }));
floor.rotation.x = -Math.PI / 2; floor.position.y = -.15; floor.receiveShadow = true; scene.add(floor);
const body = new THREE.Mesh(new THREE.BoxGeometry(1.6, .1, 1), new THREE.MeshStandardMaterial({ color: 0xc8c8c8, roughness: .4, metalness: .6 }));
body.castShadow = true; body.receiveShadow = true; scene.add(body);
const occluder = new THREE.Mesh(new THREE.BoxGeometry(.25, .3, .25), new THREE.MeshStandardMaterial({ color: 0x334455 }));
occluder.position.set(-.35, .25, .2); occluder.rotation.y = .5; occluder.castShadow = true; scene.add(occluder);
const canvases = [400, 320].map(width => { const c = document.createElement('canvas'); c.width = width; c.height = 240; return c; });
const paint = seed => canvases.forEach((c, i) => { const g = c.getContext('2d'); g.fillStyle = 'hsl(' + ((seed * 47 + i * 120) % 360) + ',70%,50%)'; g.fillRect(0, 0, c.width, 240); g.fillStyle = '#fff'; for (let x = (seed * 13) % 16; x < c.width; x += 16) g.fillRect(x, 0, 1, 240); g.fillText('frame ' + seed, 20, 120); });
paint(0);
const textures = canvases.map(c => createLcdDisplayTexture(c, renderer));
const displays = textures.map((texture, i) => { const mesh = new THREE.Mesh(new THREE.PlaneGeometry(i ? .64 : .8, .48), createLcdDisplayMaterial(texture, i ? .26 : .18, [i ? 320 : 400, 240])); mesh.name = 'Display_' + i; scene.add(mesh); return mesh; });
displays[0].position.set(-.3, .35, -.1); displays[0].rotation.set(-.6, .25, .1);
displays[1].position.set(.45, .07, .2); displays[1].rotation.set(-Math.PI / 2, 0, -.15);
uploadLcdDisplaysBeforeRender(scene, renderer, displays.map((d, i) => [d, textures[i]]));
const lcdOnly = createLcdOnlyRender(renderer, scene, camera, displays, floor);
const full = () => renderer.render(scene, camera);
const readRect = () => { const r = lcdOnly.screenRect(); const px = new Uint8Array(r.width * r.height * 4); const gl = renderer.getContext(); gl.readPixels(r.x, r.y, r.width, r.height, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };
window.run = async () => {
  const result = {};
  full(); await frame(); full(); await frame();
  const before = readRect();
  for (let seed = 1; seed <= 4; seed++) { paint(seed); textures.forEach(t => { t.needsUpdate = true; }); result.exactBeforeDraw = lcdOnly.exact(); lcdOnly.draw(); await frame(); }
  let changed = 0; const after = readRect(); for (let i = 0; i < after.length; i++) if (after[i] !== before[i]) changed++;
  result.lcdPixelsChanged = changed;
  paint(5); textures.forEach(t => { t.needsUpdate = true; });
  result.exact = compareLcdOnlyRender(renderer, lcdOnly.draw, full); await frame();
  result.exactRect = compareLcdOnlyRender(renderer, lcdOnly.draw, full, lcdOnly.screenRect()); await frame();
  occluder.material.color.set(0xaa2200);
  result.frozenChange = compareLcdOnlyRender(renderer, lcdOnly.draw, full); await frame();
  displays[1].position.y = -.3; scene.updateMatrixWorld(true); result.exactBelowFloor = lcdOnly.exact(); displays[1].position.y = .07; scene.updateMatrixWorld(true);
  result.exactRestored = lcdOnly.exact();
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(.2, .2), new THREE.MeshStandardMaterial({ transparent: true, opacity: .5 })); scene.add(glass);
  result.blendedGate = createLcdOnlyRender(renderer, scene, camera, displays, floor).exact();
  result.attributes = renderer.getContext().getContextAttributes();
  return result;
};
if (renderer) window.ready = true;
</script>`;

const three = join(root, 'node_modules/three/build');
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  try {
    if (path === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(page);
    if (modules[path]) return res.writeHead(200, { 'content-type': 'text/javascript' }).end(modules[path]);
    if (/^\/three\/[\w.]+\.js$/.test(path)) return res.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(join(three, path.slice(7))));
  } catch {}
  res.writeHead(404).end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await launchChromium(chromium);
const failures = [];
try {
  const session = await CdpSession.openPage(browser.port);
  await session.send('Runtime.enable');
  await session.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await session.waitFor('window.ready !== undefined', 30000);
  const ready = await session.evaluate('window.ready');
  if (ready !== true) throw new Error(`test page: ${ready}`);
  const r = await session.evaluate('run()');
  const check = (ok, label, detail) => { if (!ok) failures.push(label); console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}: ${detail}`); };
  console.log(`LCD-only redraw (src/scene/lcd-only-render.ts), antialias ${r.attributes.antialias}, preserveDrawingBuffer ${r.attributes.preserveDrawingBuffer}`);
  check(r.exactBeforeDraw === true, 'exact() for the open pose', String(r.exactBeforeDraw));
  check(r.lcdPixelsChanged > 1000, 'LCD-only frames changed the display pixels', `${r.lcdPixelsChanged} bytes`);
  check(r.exact.differing === 0, 'after 5 LCD-only frames, whole frame equals a full render', `${r.exact.differing} px differ (max ${r.exact.maxDelta}) of ${r.exact.width}x${r.exact.height}`);
  check(r.exactRect.differing === 0, 'display rectangle equals a full render', `${r.exactRect.differing} px differ of ${r.exactRect.width}x${r.exactRect.height}`);
  check(r.frozenChange.differing > 0, 'a non-LCD change drawn LCD-only is detected', `${r.frozenChange.differing} px differ (max ${r.frozenChange.maxDelta})`);
  check(r.exactBelowFloor === false && r.exactRestored === true, 'a display below the floor plane renders in full', `below ${r.exactBelowFloor}, restored ${r.exactRestored}`);
  check(r.blendedGate === false, 'another transparent mesh renders in full', String(r.blendedGate));
  await session.close();
} finally {
  await browser.close().catch(() => {}); server.close();
}
if (failures.length) { console.error(`test-lcd-only-render: ${failures.length} check(s) failed.`); process.exit(1); }
console.log('test-lcd-only-render: ok');
