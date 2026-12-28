import assert from 'node:assert/strict';
import test from 'node:test';
import { createMenuAudio, type AudioState, type MenuAudioEnvironment } from './audio.ts';
import type { NativeMusicTransportState } from './native-music-transport.ts';

/** Fakes record calls in order; the music transport follows the real state names. */
type Log = string[];
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));

function fakeParam() {
  return { value: 0, setValueAtTime(v: number) { this.value = v; }, cancelScheduledValues() {}, linearRampToValueAtTime(v: number) { this.value = v; } };
}
function fakeContextClass(log: Log) {
  return class FakeContext {
    static last: FakeContext | undefined;
    state: AudioContextState = 'suspended'; currentTime = 0; destination = {}; sampleRate = 48000;
    onstatechange: (() => void) | null = null;
    constructor() { FakeContext.last = this; }
    private set(next: AudioContextState) { if (this.state === next) return; this.state = next; this.onstatechange?.(); }
    createGain() { return { gain: fakeParam(), connect() {}, disconnect() {} }; }
    async resume() { log.push('context.resume'); await Promise.resolve(); this.set('running'); }
    async suspend() { log.push('context.suspend'); await Promise.resolve(); this.set('suspended'); }
    async close() { this.set('closed'); }
    async decodeAudioData() { return {}; }
  };
}
function fakeTransport(log: Log) {
  let state: NativeMusicTransportState = 'idle';
  return {
    get state() { return state; },
    async prepare() { state = 'prepared'; },
    async start() { state = 'starting'; log.push('music.start'); await Promise.resolve(); state = 'playing'; return { epoch: 1, entry: 'music' as const, firstContextFrame: 0, missedByFrames: 0 }; },
    async pause() { log.push('music.pause'); state = 'paused'; return { epoch: 1, contextFrame: 0, outputConsumed: 0 }; },
    async resume() { log.push('music.resume'); state = 'playing'; return { epoch: 1, contextFrame: 0, outputConsumed: 0 }; },
    async stop() { log.push('music.stop'); state = 'stopping'; await settle(5); state = 'prepared'; },
    dispose() { state = 'disposed'; },
    status() { return { state } as ReturnType<ReturnType<typeof import('./native-music-transport.ts').createNativeMusicTransport>['status']>; },
  };
}
function harness(options: { hidden?: boolean } = {}) {
  const log: Log = [];
  const page = Object.assign(new EventTarget(), { visibilityState: (options.hidden ? 'hidden' : 'visible') as DocumentVisibilityState });
  const Context = fakeContextClass(log), transport = fakeTransport(log);
  const environment: MenuAudioEnvironment = {
    fetch: (async () => new Response(JSON.stringify({ schema: 1, cues: {} }))) as typeof fetch,
    AudioContext: Context as unknown as typeof AudioContext,
    createMusicTransport: (() => transport) as unknown as MenuAudioEnvironment['createMusicTransport'],
    loadMusicPack: async () => ({ manifest: {}, files: [] }),
    document: page as unknown as Document,
  };
  const audio = createMenuAudio('/os/audio/audio.json', environment);
  const home: AudioState = { home: true, powered: true, sleeping: false, muted: false, volume: .35, elapsedMs: 0, homeUpdates: 1 };
  const app: AudioState = { ...home, home: false };
  const setHidden = (hidden: boolean) => { page.visibilityState = hidden ? 'hidden' : 'visible'; page.dispatchEvent(new Event('visibilitychange')); };
  return { audio, log, transport, home, app, setHidden, context: () => Context.last! };
}
const pauses = (log: Log) => log.filter(entry => entry === 'context.suspend' || entry === 'music.pause');

test('hidden HOME music keeps playing: no pause, no suspend', async () => {
  const h = harness();
  await h.audio.unlock(); h.audio.update(h.home); await settle();
  assert.equal(h.transport.state, 'playing');
  h.log.length = 0;
  h.setHidden(true); h.audio.update(h.home); await settle();
  assert.deepEqual(h.log, []);
  assert.equal(h.transport.state, 'playing'); assert.equal(h.context().state, 'running');
  h.audio.dispose();
});

test('sleep and mute keep synthesizing while hidden, so the sequence position still advances', async () => {
  for (const change of [{ sleeping: true }, { muted: true }]) {
    const h = harness();
    await h.audio.unlock(); h.audio.update(h.home); await settle();
    h.audio.update({ ...h.home, ...change }); h.setHidden(true); await settle();
    h.audio.update({ ...h.home, ...change }); await settle();
    assert.deepEqual(pauses(h.log), [], JSON.stringify(change));
    assert.equal(h.transport.state, 'playing'); assert.equal(h.context().state, 'running');
    h.audio.dispose();
  }
});

test('a hidden page with nothing audible suspends; showing resumes', async () => {
  const h = harness();
  await h.audio.unlock(); h.audio.update(h.home); await settle();
  h.audio.update(h.app); await settle();
  assert.equal(h.transport.state, 'prepared');
  h.log.length = 0;
  h.setHidden(true); await settle();
  assert.deepEqual(h.log, ['context.suspend']); assert.equal(h.context().state, 'suspended');
  assert.equal(h.audio.status().idleSuspended, true);
  h.setHidden(false); await settle();
  assert.deepEqual(h.log, ['context.suspend', 'context.resume']); assert.equal(h.context().state, 'running');
  h.audio.dispose();
});

test('hiding while music is stopping waits for the stop, then suspends', async () => {
  const h = harness();
  await h.audio.unlock(); h.audio.update(h.home); await settle();
  h.audio.update(h.app); h.setHidden(true);
  assert.equal(h.transport.state, 'stopping'); assert.equal(h.context().state, 'running');
  await settle();
  assert.equal(h.transport.state, 'prepared'); assert.equal(h.context().state, 'suspended');
  h.audio.dispose();
});

test('demand while idle-suspended wakes the context: a cue, or HOME music', async () => {
  const h = harness();
  await h.audio.unlock(); h.audio.update(h.app); h.setHidden(true); await settle();
  assert.equal(h.context().state, 'suspended');
  h.audio.play('select', false, .35);
  assert.equal(h.audio.status().idleSuspended, false, 'a queued cue wakes the context');
  await settle(); assert.equal(h.context().state, 'suspended', 'idle again once the cue queue drained');
  h.audio.update(h.home); await settle(60);
  assert.equal(h.context().state, 'running'); assert.equal(h.transport.state, 'playing');
  h.audio.dispose();
});

test('rapid toggling settles on the final visibility', async () => {
  for (const finalHidden of [false, true]) {
    const h = harness();
    await h.audio.unlock(); h.audio.update(h.app); await settle();
    for (let i = 0; i < 20; i++) { h.setHidden(i % 2 === 0); await new Promise(resolve => setTimeout(resolve, i % 3)); }
    h.setHidden(finalHidden); await settle(60);
    assert.equal(h.context().state, finalHidden ? 'suspended' : 'running');
    assert.equal(h.audio.status().failure, undefined);
    h.audio.dispose();
  }
});

test('hidden before the first gesture changes nothing; dispose removes the listener', async () => {
  const h = harness({ hidden: true });
  h.audio.update(h.app); await settle();
  h.setHidden(false); await settle();
  assert.equal(h.audio.status().state, 'locked'); assert.deepEqual(h.log, []);
  await h.audio.unlock(); h.audio.update(h.app); await settle();
  h.audio.dispose(); h.log.length = 0;
  h.setHidden(true); await settle();
  assert.deepEqual(h.log, []);
});
