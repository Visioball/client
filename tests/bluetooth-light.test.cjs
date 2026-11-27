/* global __dirname */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

async function createSession(write, platform = 'web', initialStatus = null, disconnectDuringRead = false, audioModes = null) {
  const timers = [];
  let statusListener;
  let disconnectListener;
  let discoveryCount = 0;
  const statusValue = initialStatus ? Uint8Array.from(initialStatus) : null;
  const catalogValue = audioModes ? Buffer.from(JSON.stringify({ version: 1, modes: audioModes })) : null;
  const catalog = {
    uuid: 'a1b2c3d4-1111-2222-3333-abcdefabcdf1',
    isReadable: true,
    async readValue() { return new DataView(catalogValue.buffer, catalogValue.byteOffset, catalogValue.length); },
    async read() { return { value: catalogValue.toString('base64') }; },
  };
  const status = {
    uuid: 'a1b2c3d4-1111-2222-3333-abcdefabcdf0',
    isReadable: true,
    isNotifiable: true,
    value: statusValue ? new DataView(statusValue.buffer) : null,
    async readValue() {
      if (disconnectDuringRead) disconnectListener();
      return this.value;
    },
    async read() { return { value: Buffer.from(statusValue).toString('base64') }; },
    async startNotifications() { return this; },
    addEventListener(_type, listener) { statusListener = listener; },
    removeEventListener() { statusListener = undefined; },
  };
  const characteristic = {
    uuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a8',
    isWritableWithResponse: true,
    isWritableWithoutResponse: false,
    async writeWithResponse(value) { await write(Buffer.from(value, 'base64')); },
    writeValueWithResponse: write,
  };
  const device = {
    id: 'ball',
    name: 'Visioball',
    localName: 'Visioball',
    rssi: null,
    async discoverAllServicesAndCharacteristics() { discoveryCount += 1; return this; },
    async services() {
      return [{
        uuid: '4fafc201-1fb5-459e-8fcc-c5c9c331914b',
        async characteristics() { return [characteristic, ...(initialStatus ? [status] : []), ...(audioModes ? [catalog] : [])]; },
      }];
    },
    gatt: {
      connected: false,
      async connect() {
        this.connected = true;
        return {
          async getPrimaryService() {
            return {
              async getCharacteristic(uuid) {
                if (uuid === catalog.uuid && audioModes) return catalog;
                if (uuid === status.uuid && initialStatus) return status;
                if (uuid.startsWith('a1b2c3d4')) throw new Error('Characteristic unavailable');
                return characteristic;
              },
            };
          },
        };
      },
      disconnect() { this.connected = false; },
    },
    addEventListener(_type, listener) { disconnectListener = listener; },
    monitorCharacteristicForService(_service, _uuid, listener) {
      statusListener = (_event) => listener(null, { value: Buffer.from(status.value.buffer).toString('base64') });
      return { remove() { statusListener = undefined; } };
    },
  };
  class BleManager {
    async state() { return 'PoweredOn'; }
    async isDeviceConnected() { return false; }
    async connectToDevice() { return device; }
    onDeviceDisconnected() { return { remove() {} }; }
  }
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'bluetoothService.ts'), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  const protocolSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'communicationProtocol.ts'), 'utf8');
  const protocolExports = {};
  vm.runInNewContext(ts.transpileModule(protocolSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports: protocolExports, Error });
  vm.runInNewContext(js, {
    exports,
    require(name) {
      if (name === 'react-native') return { Platform: { OS: platform } };
      if (name === 'react-native-ble-plx') return { BleManager, State: { PoweredOn: 'PoweredOn' } };
      if (name === '@react-native-async-storage/async-storage') {
        return { default: { async setItem() {} } };
      }
      if (name === '../utils/storage') return { STORAGE_KEYS: {} };
      if (name === './communicationProtocol') return protocolExports;
      throw new Error(`Unexpected import: ${name}`);
    },
    navigator: { bluetooth: { async requestDevice() { return device; } } },
    TextEncoder,
    Error,
    setTimeout(callback, ms) { timers.push(ms); return setTimeout(callback, 0); },
    clearTimeout,
    setInterval,
    clearInterval,
    console: { warn() {} },
  });

  const [ball] = platform === 'web'
    ? await exports.scanForVisioballs()
    : [{ id: 'ball', name: 'Visioball' }];
  const connected = await exports.connectToBall(ball);
  if (platform !== 'web') await new Promise(resolve => setImmediate(resolve));
  function notify(bytes) {
    const data = Uint8Array.from(bytes);
    status.value = new DataView(data.buffer);
    statusListener?.({ target: status });
  }
  return { service: exports, timers, notify, connected, getDiscoveryCount: () => discoveryCount };
}

const catalogEntries = [
  { index: 0, name: 'Musicbox', type: 'sf2' },
  { index: 1, name: 'Piano', type: 'sf2' },
  { index: 2, name: 'Xylophone', type: 'sf2' },
  { index: 3, name: 'Fireball', type: 'wav' },
  { index: 4, name: 'Hedwigs Theme', type: 'wav' },
  { index: 5, name: 'Synth', type: 'synth' },
];

for (const platform of ['web', 'ios']) {
  test(`${platform} reads the ball audio catalog and confirms selections from status v2`, async () => {
    let notifySelection;
    const { service, notify } = await createSession(async bytes => {
      if (Buffer.from(bytes).toString() === 'MODE:4') notifySelection();
    }, platform, [2, 0, 40, 1, 0, 5], false, catalogEntries);
    const modes = service.getBluetoothSessionSnapshot().audioModes;
    assert.deepEqual(Array.from(modes, mode => mode.title), catalogEntries.map(entry => entry.name));
    assert.equal(modes[4].category, 'WAV DSP');
    assert.equal(modes[4].id, 'hedwigs-theme');
    assert.equal(service.getBluetoothSessionSnapshot().audioCatalogError, null);
    notifySelection = () => notify([2, 2, 40, 1, 0, 4]);
    await service.selectBallAudioMode(4);
    assert.equal(service.getBluetoothSessionSnapshot().deviceStatus.audioModeIndex, 4);
    await assert.rejects(service.selectBallAudioMode(24), /not available/);
    notify([2, 0, 40, 1, 0, 255]);
    assert.equal(service.getBluetoothSessionSnapshot().deviceStatus.audioModeIndex, null);
  });
}

test('missing audio catalog reports an error instead of showing hardcoded tracks', async () => {
  const { service } = await createSession(async () => {});
  assert.equal(service.getBluetoothSessionSnapshot().audioModes.length, 0);
  assert.match(service.getBluetoothSessionSnapshot().audioCatalogError, /unavailable/i);
});

test('light configurations are chunked and serialized with other commands', async () => {
  const writes = [];
  const { service } = await createSession(async bytes => {
    assert.ok(bytes.length <= 20);
    await new Promise(resolve => setImmediate(resolve));
    writes.push(Buffer.from(bytes).toString('utf8'));
  });
  await Promise.all([
    service.setBallLightEnabled(true),
    service.sendCommandToBall('PLAY'),
    service.setBallLightIntensity(128),
  ]);
  assert.equal(writes.join(''), '{"configuration":{"light":{"status":true}}}PLAY{"configuration":{"light":{"intensity":128}}}');
  assert.equal(writes.filter(chunk => chunk === 'PLAY').length, 1);
  await assert.rejects(service.setBallLightIntensity(256), /between 0 and 255/);
});

for (const platform of ['web', 'ios']) {
  test(`${platform} reads and updates the versioned device status`, async () => {
    const { service, notify } = await createSession(async () => {}, platform, [1, 3, 128, 42, 0]);
    let snapshot = service.getBluetoothSessionSnapshot();
    assert.equal(snapshot.deviceStatus.lightEnabled, true);
    assert.equal(snapshot.deviceStatus.audioPlaying, true);
    assert.equal(snapshot.deviceStatus.audioVolume, 42);
    assert.equal(snapshot.deviceStatus.batteryLevel, null);
    const confirmed = service.waitForDeviceStatus(value => !value.lightEnabled);
    notify([1, 28, 64, 0, 75]);
    await confirmed;
    snapshot = service.getBluetoothSessionSnapshot();
    assert.equal(snapshot.deviceStatus.lightEnabled, false);
    assert.equal(snapshot.deviceStatus.lightIntensity, 64);
    assert.equal(snapshot.batteryLevel, 75);
    assert.equal(snapshot.batteryIsCharging, true);
    notify([2, 0, 0, 0, 0]);
    assert.equal(service.getBluetoothSessionSnapshot().deviceStatus, null);
    assert.match(service.getBluetoothSessionSnapshot().deviceStatusError, /unsupported/);
  });
}

test('disconnecting during the initial web status read does not report a successful connection', async () => {
  const { service, connected } = await createSession(async () => {}, 'web', [1, 3, 128, 42, 0], true);
  assert.equal(connected, false);
  assert.equal(service.getBluetoothSessionSnapshot().isConnected, false);
  assert.equal(service.getBluetoothSessionSnapshot().deviceStatus, null);
});

test('a superseded status confirmation can be cancelled', async () => {
  const { service, notify } = await createSession(async () => {}, 'web', [1, 3, 128, 42, 0]);
  const controller = new AbortController();
  const confirmation = service.waitForDeviceStatus(status => status.audioVolume === 30, controller.signal);
  controller.abort();
  await assert.rejects(confirmation, /cancelled/);
  notify([1, 3, 128, 30, 0]);
  assert.equal(service.getBluetoothSessionSnapshot().deviceStatus.audioVolume, 30);
});

test('native BLE writes send the same ordered 20-byte configuration chunks', async () => {
  const writes = [];
  const { service } = await createSession(async bytes => {
    assert.ok(bytes.length <= 20);
    writes.push(Buffer.from(bytes).toString('utf8'));
  }, 'ios');
  await Promise.all([service.setBallLightIntensity(255), service.sendCommandToBall('PAUSE')]);
  assert.equal(writes.join(''), '{"configuration":{"light":{"intensity":255}}}PAUSE');
});

test('native BLE commands reuse the characteristic discovered at connection', async () => {
  const { service, getDiscoveryCount } = await createSession(async () => {}, 'ios');
  const afterConnection = getDiscoveryCount();
  await service.sendCommandToBall('PLAY');
  await service.sendCommandToBall('VOL:30');
  assert.equal(getDiscoveryCount(), afterConnection);
});

test('failed configuration waits for firmware timeout before the next command', async () => {
  const writes = [];
  let count = 0;
  const { service, timers } = await createSession(async bytes => {
    count += 1;
    if (count === 2) throw new Error('Write failed');
    writes.push(Buffer.from(bytes).toString('utf8'));
  });
  const light = service.setBallLightEnabled(false);
  const play = service.sendCommandToBall('PLAY');
  await assert.rejects(light, /Write failed/);
  await play;
  assert.ok(timers.includes(5100));
  assert.equal(writes.at(-1), 'PLAY');
});

test('commands queued on a previous connection are not sent after reconnecting', async () => {
  let release;
  const writes = [];
  const { service } = await createSession(async bytes => {
    writes.push(Buffer.from(bytes).toString('utf8'));
    if (writes.length === 1) await new Promise(resolve => { release = resolve; });
  });
  const light = service.setBallLightEnabled(true);
  while (!release) await new Promise(resolve => setImmediate(resolve));
  const play = service.sendCommandToBall('PLAY');
  await service.disconnectFromBall();
  const [ball] = await service.scanForVisioballs();
  await service.connectToBall(ball);
  release();
  await assert.rejects(light, /connection changed/);
  await assert.rejects(play, /connection changed/);
  await service.setBallLightIntensity(0);
  assert.equal(writes.slice(1).join(''), '{"configuration":{"light":{"intensity":0}}}');
});
