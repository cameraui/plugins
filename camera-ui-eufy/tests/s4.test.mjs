// Run after compilation using node --test tests/s4.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import Eufy from '../dist/index.js';
import { EufyCamera } from '../dist/camera.js';
import { ownsMotor, updateViews } from '../dist/lenses.js';
import { trackingSettings } from '../dist/tracking.js';
import { lensOptions } from '../dist/utils.js';

function fixture() {
  const sn = 'T8172-example';
  const record = { sn, deviceClass: 'camera', model: 'T8172', name: 'Test' };
  const state = { views: undefined, refreshed: 0, pushed: [] };
  const device = { sn, camera: () => ({ views: () => state.views }) };
  const controller = { sn, boundDevice: device, refreshSensors: async () => state.refreshed++ };
  const plugin = Object.create(Eufy.prototype);
  Object.assign(plugin, {
    account: {},
    views: new Map(),
    records: new Map([[sn, record]]),
    cameras: new Map([[sn, controller]]),
    cameraDevices: new Map([['primary', { nativeId: sn }]]),
    isIgnored: () => false,
  });
  Object.defineProperty(plugin, 'api', { value: { deviceManager: { pushDiscoveredCameras: async (rows) => state.pushed.push(rows) } } });
  return { sn, device, plugin, state };
}

test('discovery picks up late lens data without opening a live stream', async () => {
  const { sn, plugin, state } = fixture();
  assert.deepEqual(await plugin.onDiscoverCameras(), []);
  state.views = [0, 1];
  const rows = await plugin.onDiscoverCameras();
  assert.deepEqual(
    rows.map((r) => r.id),
    ['eufy:' + sn + ':view1'],
  );
  assert.equal(rows[0].name, 'Test Lens 2');
  plugin.cameraDevices.set('secondary', { nativeId: sn + ':view1' });
  assert.deepEqual(await plugin.onDiscoverCameras(), []);
  assert.equal(state.refreshed, 1);
});

test('capability event publishes changes only once and ignores stale accounts', async () => {
  const { sn, plugin, state } = fixture();
  state.views = [0, 1];
  await plugin.onCapabilitiesGained({}, sn);
  assert.equal(state.refreshed, 0);
  await plugin.onCapabilitiesGained(plugin.account, sn);
  await plugin.onCapabilitiesGained(plugin.account, sn);
  assert.equal(state.pushed.length, 1);
  assert.equal(state.pushed[0][0].id, 'eufy:' + sn + ':view1');
});

test('cache copies lens IDs and tolerates a transient missing list', () => {
  const { sn, device, state } = fixture();
  const cache = new Map();
  state.views = [0, 1];
  assert.equal(updateViews(cache, device), true);
  state.views.pop();
  state.views = undefined;
  assert.equal(updateViews(cache, device), false);
  assert.deepEqual(cache.get(sn), [0, 1]);
});

test('single view remains unchanged, dual routes the requested actual view ID', () => {
  const { device, state } = fixture();
  assert.deepEqual(lensOptions(device, 0), {});
  assert.equal(ownsMotor(0, undefined), true);
  state.views = [0, 2];
  assert.deepEqual(lensOptions(device, 2), { view: 2 });
  assert.equal(ownsMotor(0, state.views), false);
  assert.equal(ownsMotor(2, state.views), true);
  assert.equal(ownsMotor(1, state.views), false);
});

test('late list unregisters the obsolete primary PTZ exactly once', async () => {
  const { device, state, sn } = fixture();
  const removed = [];
  const c = new EufyCamera({ logger: { log() {} }, removeSensor: async (id) => removed.push(id) }, sn, 0);
  const ptz = { id: 'old', device };
  Object.assign(c, { ptzControl: ptz, bindables: [ptz], motionSensor: {}, objectSensor: {} });
  device.has = () => false;
  state.views = [0, 1];
  for (let i = 0; i < 2; i++) await c.addSensors(device, { client: { powerTierOf: () => 'battery' } });
  state.views = undefined;
  device.ptz = () => ({});
  await c.addSensors(device, { client: { powerTierOf: () => 'battery' } });
  assert.deepEqual(removed, ['old']);
  assert.equal(c.bindables.length, 0);
  assert.equal(ptz.device, undefined);
});

test('native controls are opt-in, apply to the current device and validate writes', async () => {
  const calls = [];
  const device = { sn: 'T8172-demo', ptz: () => ({ setMotionTracking: () => assert.fail(), setRotationSpeed: () => assert.fail() }) };
  const current = () => ({ ptz: () => ({ motionTracking: false, rotationSpeed: 3, setMotionTracking: (b) => calls.push(b), setRotationSpeed: (n) => calls.push(n) }) });
  const [toggle, speed] = trackingSettings(device, 0, current);
  assert.equal(await toggle.onGet(), false);
  assert.equal(await speed.onGet(), '3');
  await assert.rejects(speed.onSet('4'));
  await assert.rejects(toggle.onSet('off'));
  assert.deepEqual(calls, []);
  await toggle.onSet(true);
  await speed.onSet('5');
  assert.deepEqual(calls, [true, 5]);
  assert.deepEqual(trackingSettings(device, 1, current), []);
  assert.deepEqual(trackingSettings({ ...device, sn: 'T8425-example' }, 0, current), []);
  assert.deepEqual(trackingSettings({ sn: device.sn }, 0, current), []);
});

test('all-lens request only changes S4 primary, respects other devices and explicit secondary', () => {
  const { state, device } = fixture();
  state.views = [0, 1];
  assert.deepEqual(lensOptions(device, 0), { view: 0 });
  assert.deepEqual(lensOptions(device, 0, true), {});
  assert.deepEqual(lensOptions(device, 1, true), { view: 1 });
  assert.deepEqual(lensOptions({ ...device, sn: 'T8425' }, 0, true), { view: 0 });
  state.views = undefined;
  assert.deepEqual(lensOptions(device, 0, true), {});
});

test('S4 native mode is off by default and restarts only its own primary relay', async () => {
  const { sn, device } = fixture();
  const actions = [];
  const c = new EufyCamera({ logger: {}, createStorage: (x) => x, disconnect: () => actions.push('disconnect'), connect: () => actions.push('connect') }, sn, 0);
  c.device = device;
  c.stopRelay = async () => actions.push('stop');
  c.ensureRelay = async () => actions.push('start');
  const opt = c.createStorage(device).find((x) => x.key === 's4AllLenses');
  assert.equal(opt.defaultValue, false);
  assert.equal(opt.store, true);
  assert.deepEqual(actions, []);
  await opt.onSet(true);
  assert.deepEqual(actions, ['disconnect', 'stop', 'start', 'connect']);
  c.view = 1;
  assert.equal(
    c.createStorage(device).some((x) => x.key === 's4AllLenses'),
    false,
  );
});

import { s4Quality } from '../dist/s4-quality.js';

test('quality uses reported choices and only writes live quality', async () => {
  const writes = [];
  const device = {
    sn: 'T8172-A',
    properties: [{ name: 'streamingQuality', enumValues: { 6: 'HD', 11: '4K' } }],
    camera: () => ({ streamingQuality: 6, recordingQuality: 11, setStreamingQuality: (n) => writes.push(n) }),
  };
  const [status, quality] = s4Quality(
    device,
    0,
    () => device,
    () => ({ width: 3840, height: 2160, at: 123, codec: 'h265' }),
  );
  assert.equal(JSON.parse(await status.onGet()).frame.width, 3840);
  assert.equal(JSON.parse(await status.onGet()).tracking, null);
  assert.equal(await quality.onGet(), '6');
  await assert.rejects(quality.onSet('1'));
  assert.deepEqual(writes, []);
  await quality.onSet('11');
  assert.deepEqual(writes, [11]);
  device.properties = [];
  await assert.rejects(quality.onSet('11'));
  assert.equal(
    s4Quality(
      device,
      0,
      () => device,
      () => undefined,
    ).length,
    1,
  );
  assert.equal(
    s4Quality(
      device,
      1,
      () => device,
      () => undefined,
    ).length,
    0,
  );
  assert.equal(
    s4Quality(
      { ...device, sn: 'T8425' },
      0,
      () => device,
      () => undefined,
    ).length,
    0,
  );
});

import { EufyLiveSource } from '../dist/stream.js';
import { EventEmitter } from 'node:events';
test('follows codec parameter changes after the startup probe despite stale frame headers', async () => {
  const seen = [];
  const source = new EufyLiveSource({ sn: 'T8172-demo' }, 0, 10000, {}, true, (v) => seen.push(v.width));
  const bus = new EventEmitter();
  const probe = source.probe(bus);
  source.video = { write: () => true };
  source.videoTimeline = { push() {} };
  const frame = { keyframe: true, width: 1280, height: 720, codec: 'h265', data: Buffer.alloc(0) };
  bus.emit('video-config', { width: 1280, height: 720, codec: 'h265' });
  bus.emit('video', frame);
  source.writeVideo(frame);
  await probe;
  bus.emit('video-config', { width: 3840, height: 2160, codec: 'h265' });
  source.writeVideo(frame);
  assert.deepEqual(seen, [1280, 3840]);
});

import { Focus, centeredPerson } from '../dist/s4-focus.js';
function aimFixture() {
  const steps = [];
  const camera = { disabled: false, privacy: { enabled: false }, connected: true, ptzAutotrack: { enabled: true }, logger: { log() {}, warn() {} } };
  const motor = { rotate: async (dir) => steps.push(dir), zoom: async (z) => steps.push(z) };
  const ctrl = new Focus(
    camera,
    () => ({ ptz: () => motor }),
    () => true,
  );
  return { ctrl, camera, motor, steps };
}
function event(changes = {}) {
  return {
    lastUpdate: Date.now(),
    segments: [{ detections: [{ label: 'person', score: 0.91, moving: true, maxCount: 1, path: { exitX: 0.5, exitY: 0.75 }, ...changes }] }],
  };
}
test('auto zoom requires a single moving confident person centred in the lower view', () => {
  assert.equal(centeredPerson(event()), true);
  for (const change of [
    { label: 'car' },
    { moving: false },
    { maxCount: 2 },
    { score: 0.6 },
    { path: { exitX: 0.5, exitY: 0.25 } },
    { path: undefined },
    { alert: false },
  ]) {
    assert.equal(centeredPerson(event(change)), false);
  }
});
test('aim validates, throttles and holds off software controls', async () => {
  const { ctrl, steps } = aimFixture();
  await ctrl.command({ action: 'left' });
  assert.equal(ctrl.paused(), true);
  await assert.rejects(ctrl.command({ action: 'right' }));
  ctrl.last = 0;
  await assert.rejects(ctrl.command({ action: 'rotate360' }));
  assert.deepEqual(steps, ['left']);
});
test('privacy and absent zoom fail closed', async () => {
  const { ctrl, steps, camera, motor } = aimFixture();
  camera.privacy.enabled = true;
  await assert.rejects(ctrl.command({ action: 'right' }));
  camera.privacy.enabled = false;
  delete motor.zoom;
  await assert.rejects(ctrl.command({ action: 'tele' }));
  assert.deepEqual(steps, []);
});
test('3x opt in, only on target, single burst, resets on disconnect', async () => {
  const { ctrl, steps } = aimFixture();
  await ctrl.follow(event());
  await ctrl.command({ action: 'autoOn' });
  await ctrl.follow(event({ label: 'vehicle' }));
  assert.deepEqual(steps, []);
  await ctrl.follow(event());
  await ctrl.follow(event());
  assert.deepEqual(steps, [3]);
  await ctrl.stop();
  assert.deepEqual(steps, [3, 1]);
});
test('manual 3x and 1x independent of missing rotation speed', async () => {
  const { ctrl, steps } = aimFixture();
  await ctrl.command({ action: 'tele' });
  ctrl.last = 0;
  await ctrl.command({ action: 'wide' });
  assert.deepEqual(steps, [3, 1]);
});

test('unverified point aim never dispatches a motor command, even through legacy API', async () => {
  const { ctrl, steps } = aimFixture();
  assert.equal(ctrl.info().pointAim, false);
  await assert.rejects(ctrl.command({ action: 'aim', pan: 20, tilt: 20 }), /coordinate command not verified/);
  await assert.rejects(ctrl.command({ action: 'pointAim', x: 1, y: 0 }), /coordinate command not verified/);
  await ctrl.command({ action: 'aimCancel' });
  assert.deepEqual(steps, []);
});

test('S4 manual zoom and variable steps use supported SDK operations, not unverified points', async () => {
  const { Focus } = await import('../dist/s4-focus.js');
  const commands = [];
  const camera = { connected: true, disabled: false, privacy: { enabled: false }, logger: { log() {}, warn() {} } };
  const motor = { rotate: async (...args) => commands.push(['rotate', ...args]), zoom: async (n) => commands.push(['zoom', n]) };
  const f = new Focus(
    camera,
    () => ({ ptz: () => motor }),
    () => true,
  );
  assert.equal(f.info().pointAim, false);
  assert.equal(f.info().variableStep, true);
  assert.equal(f.info().hybridZoom, true);
  const clock = Date.now;
  let now = 100000;
  Date.now = () => now;
  try {
    for (const [action, factor] of [
      ['tele', 3],
      ['hybrid5', 5],
      ['hybrid8', 8],
      ['wide', 1],
    ]) {
      await f.command({ action });
      assert.deepEqual(commands.at(-1), ['zoom', factor]);
      now += 1000;
    }
    await f.command({ action: 'left', step: 0.5 });
    assert.deepEqual(commands.at(-1), ['rotate', 'left', 0.5]);
    now += 1000;
    const count = commands.length;
    await assert.rejects(f.command({ action: 'left', step: 4 }), /step size/);
    now += 1000;
    await assert.rejects(f.command({ action: 'plateOn' }), /Invalid S4 action/);
    assert.equal(commands.length, count);
  } finally {
    Date.now = clock;
    await f.stop();
  }
});
