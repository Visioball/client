/* global __dirname */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

async function createSession(write, platform = 'web') {
  const timers = [];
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
    async discoverAllServicesAndCharacteristics() { return this; },
    async services() {
      return [{
        uuid: '4fafc201-1fb5-459e-8fcc-c5c9c331914b',
        async characteristics() { return [characteristic]; },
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
                if (uuid.startsWith('a1b2c3d4')) throw new Error('No battery characteristic');
                return characteristic;
              },
            };
          },
        };
      },
      disconnect() { this.connected = false; },
    },
    addEventListener() {},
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
  vm.runInNewContext(js, {
    exports,
    require(name) {
      if (name === 'react-native') return { Platform: { OS: platform } };
      if (name === 'react-native-ble-plx') return { BleManager, State: { PoweredOn: 'PoweredOn' } };
      if (name === '@react-native-async-storage/async-storage') {
        return { default: { async setItem() {} } };
      }
      if (name === '../utils/storage') return { STORAGE_KEYS: {} };
      throw new Error(`Unexpected import: ${name}`);
    },
    navigator: { bluetooth: { async requestDevice() { return device; } } },
    TextEncoder,
    setTimeout(callback, ms) { timers.push(ms); return setTimeout(callback, 0); },
    clearTimeout,
    setInterval,
    clearInterval,
    console,
  });
  const [ball] = platform === 'web'
    ? await exports.scanForVisioballs()
    : [{ id: 'ball', name: 'Visioball' }];
  await exports.connectToBall(ball);
  return { service: exports, timers };
}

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

test('native BLE writes send the same ordered 20-byte configuration chunks', async () => {
  const writes = [];
  const { service } = await createSession(async bytes => {
    assert.ok(bytes.length <= 20);
    writes.push(Buffer.from(bytes).toString('utf8'));
  }, 'ios');
  await Promise.all([service.setBallLightIntensity(255), service.sendCommandToBall('PAUSE')]);
  assert.equal(writes.join(''), '{"configuration":{"light":{"intensity":255}}}PAUSE');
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
