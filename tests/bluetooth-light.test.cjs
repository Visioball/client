/* global __dirname */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

async function createSession(write, platform = 'web', initialStatus = null, disconnectDuringRead = false, audioModes = null, controlledReconnectTimers = false, reliableWrites = true, otaInitialStatus = null) {
  const timers = [];
  const pendingTimers = new Map();
  let nextTimer = 1;
  let statusListener;
  let disconnectListener;
  let nativeDisconnectListener;
  let connectAttempts = 0;
  let failConnect = false;
  let failCancel = false;
  let discoveryCount = 0;
  const statusValue = initialStatus ? Uint8Array.from(initialStatus) : null;
  let otaStatusValue = otaInitialStatus === null ? null : Uint8Array.from(otaInitialStatus);
  const otaStatus = {
    uuid: 'a1b2c3d4-1111-2222-3333-abcdefabcdf2',
    isReadable: true,
    async readValue() { return new DataView(otaStatusValue.buffer); },
    async read() { return { value: Buffer.from(otaStatusValue).toString('base64') }; },
  };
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
    isWritableWithResponse: reliableWrites,
    isWritableWithoutResponse: !reliableWrites,
    async writeWithResponse(value) { await write(Buffer.from(value, 'base64')); },
    writeValueWithResponse: reliableWrites ? write : undefined,
    writeValue: write,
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
        async characteristics() { return [characteristic, ...(initialStatus ? [status] : []), ...(audioModes ? [catalog] : []), ...(otaStatusValue ? [otaStatus] : [])]; },
      }];
    },
    gatt: {
      connected: false,
      async connect() {
        connectAttempts += 1;
        if (failConnect) throw new Error('Connection failed');
        this.connected = true;
        return {
          async getPrimaryService() {
            return {
              async getCharacteristic(uuid) {
                if (uuid === otaStatus.uuid && otaStatusValue) return otaStatus;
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
    async connectToDevice() {
      connectAttempts += 1;
      if (failConnect) throw new Error('Connection failed');
      return device;
    }
    async cancelDeviceConnection() {
      if (failCancel) throw new Error('Disconnect failed');
      nativeDisconnectListener?.();
    }
    onDeviceDisconnected(_id, listener) {
      nativeDisconnectListener = listener;
      return { remove() { nativeDisconnectListener = undefined; } };
    }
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
        return { default: { async setItem() {}, async removeItem() {} } };
      }
      if (name === '../utils/storage') return { STORAGE_KEYS: {} };
      if (name === './communicationProtocol') return protocolExports;
      throw new Error(`Unexpected import: ${name}`);
    },
    navigator: { bluetooth: { async requestDevice() { return device; } } },
    TextEncoder,
    Error,
    setTimeout(callback, ms) {
      timers.push(ms);
      if ((controlledReconnectTimers || disconnectDuringRead) && (ms === 1500 || ms === 5000)) {
        const id = nextTimer++;
        pendingTimers.set(id, callback);
        return id;
      }
      return setTimeout(callback, 0);
    },
    clearTimeout(id) { if (!pendingTimers.delete(id)) clearTimeout(id); },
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
  function loseConnection() {
    if (platform === 'web') {
      device.gatt.connected = false;
      disconnectListener?.();
    } else {
      nativeDisconnectListener?.();
    }
  }
  async function runReconnectTimer() {
    const [id, callback] = pendingTimers.entries().next().value;
    pendingTimers.delete(id);
    callback();
    await new Promise(resolve => setImmediate(resolve));
  }
  return {
    service: exports, timers, notify, connected, loseConnection, runReconnectTimer,
    getDiscoveryCount: () => discoveryCount, getConnectAttempts: () => connectAttempts,
    setConnectFailure: value => { failConnect = value; },
    setOtaStatus: value => { otaStatusValue = Uint8Array.from(value); },
    setCancelFailure: value => { failCancel = value; }, pendingTimerCount: () => pendingTimers.size,
  };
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
  test(`${platform} confirms OTA changes using the ball status`, async () => {
    let updateStatus;
    let command = '';
    const { service, setOtaStatus } = await createSession(async bytes => {
      command += Buffer.from(bytes).toString();
      if (command.endsWith('}}}')) {
        updateStatus(JSON.parse(command).configuration.ota.enabled);
        command = '';
      }
    }, platform, null, false, null, false, true, [0]);
    updateStatus = enabled => setOtaStatus([enabled ? 1 : 0]);
    assert.equal(await service.readBallOtaStatus(), false);
    await service.setBallOtaEnabled(true);
    assert.equal(await service.readBallOtaStatus(), true);
    await service.setBallOtaEnabled(false);
    assert.equal(await service.readBallOtaStatus(), false);
    setOtaStatus([2]);
    await assert.rejects(service.readBallOtaStatus(), /Invalid OTA status/);
  });
  test(`${platform} does not send OTA commands without status support`, async () => {
    const writes = [];
    const { service } = await createSession(async bytes => writes.push(bytes), platform);
    await assert.rejects(service.setBallOtaEnabled(true));
    assert.equal(writes.length, 0);
  });
}

for (const platform of ['web', 'ios']) {
  test(`${platform} sends light effects and colors as light configuration`, async () => {
    const writes = [];
    const { service } = await createSession(async bytes => writes.push(Buffer.from(bytes).toString()), platform);
    await service.setBallLightEffect(0);
    await service.setBallLightEffect(1);
    await service.setBallLightEffect(2);
    await service.setBallLightColor({ r: 255, g: 0, b: 42 });
    assert.equal(writes.join(''), [
      '{"configuration":{"light":{"effect":0}}}',
      '{"configuration":{"light":{"effect":1}}}',
      '{"configuration":{"light":{"effect":2}}}',
      '{"configuration":{"light":{"color":{"r":255,"g":0,"b":42}}}}',
    ].join(''));
    await assert.rejects(service.setBallLightEffect(3), /Invalid light effect/);
    await assert.rejects(service.setBallLightColor({ r: 256, g: 0, b: 0 }), /between 0 and 255/);
  });
}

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

for (const platform of ['web', 'ios']) {
  test(`${platform} ping requires a confirmed BLE write`, async () => {
    const writes = [];
    const { service } = await createSession(async bytes => writes.push(Buffer.from(bytes).toString()), platform);
    await service.sendCommandToBall('PING');
    assert.deepEqual(writes, ['PING']);
    const unreliable = await createSession(async () => assert.fail('Unexpected write'), platform, null, false, null, false, false);
    await assert.rejects(unreliable.service.sendCommandToBall('PING'), /reliable write/);
    const failing = await createSession(async () => { throw new Error('Ping failed'); }, platform);
    await assert.rejects(failing.service.sendCommandToBall('PING'), /Ping failed/);
  });
}

test('obsolete sleep and song commands are rejected', async () => {
  const { service } = await createSession(async () => assert.fail('Unexpected write'));
  for (const command of ['SLEEP', 'WAKE', 'NEXT', 'PREV', 'SONG1', 'SONG5']) {
    await assert.rejects(service.sendCommandToBall(command), /not permitted/);
  }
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
  const { service, loseConnection } = await createSession(async bytes => {
    writes.push(Buffer.from(bytes).toString('utf8'));
    if (writes.length === 1) await new Promise(resolve => { release = resolve; });
  });
  const light = service.setBallLightEnabled(true);
  while (!release) await new Promise(resolve => setImmediate(resolve));
  const play = service.sendCommandToBall('PLAY');
  loseConnection();
  const [ball] = await service.scanForVisioballs();
  await service.connectToBall(ball);
  release();
  await assert.rejects(light, /connection changed/);
  await assert.rejects(play, /connection changed/);
  await service.setBallLightIntensity(0);
  assert.equal(writes.slice(1).join(''), '{"configuration":{"light":{"intensity":0}}}');
});

for (const platform of ['web', 'ios']) {
  test(`${platform} retries unexpected loss and reconnects`, async () => {
    const session = await createSession(async () => {}, platform, null, false, null, true);
    session.setConnectFailure(true);
    session.loseConnection();
    assert.equal(session.service.getBluetoothSessionSnapshot().isConnected, false);
    assert.equal(session.pendingTimerCount(), 1);
    await session.runReconnectTimer();
    assert.equal(session.pendingTimerCount(), 1);
    session.setConnectFailure(false);
    await session.runReconnectTimer();
    assert.equal(session.service.getBluetoothSessionSnapshot().isConnected, true);
    assert.equal(session.getConnectAttempts(), 3);
    assert.equal(session.pendingTimerCount(), 0);
  });
}

test('manual web disconnect sends the command and cancels reconnect', async () => {
  const writes = [];
  const session = await createSession(async bytes => writes.push(Buffer.from(bytes).toString()));
  await session.service.disconnectFromBall();
  assert.deepEqual(writes, ['DISCONNECT']);
  assert.equal(session.service.getBluetoothSessionSnapshot().isConnected, false);
  assert.equal(session.pendingTimerCount(), 0);
});

test('native disconnect failure cancels the firmware disconnect intention', async () => {
  const writes = [];
  const session = await createSession(async bytes => writes.push(Buffer.from(bytes).toString()), 'ios');
  session.setCancelFailure(true);
  await assert.rejects(session.service.disconnectFromBall(), /Disconnect failed/);
  assert.deepEqual(writes, ['DISCONNECT', 'CANCEL_DISCONNECT']);
  assert.equal(session.service.getBluetoothSessionSnapshot().isConnected, true);
});

test('failed manual disconnect write leaves the session connected', async () => {
  const session = await createSession(async () => { throw new Error('Write failed'); });
  await assert.rejects(session.service.disconnectFromBall(), /Write failed/);
  assert.equal(session.service.getBluetoothSessionSnapshot().isConnected, true);
});

test('manual disconnect cancels a pending retry after loss', async () => {
  const session = await createSession(async () => {}, 'web', null, false, null, true);
  session.loseConnection();
  assert.equal(session.pendingTimerCount(), 1);
  await session.service.disconnectFromBall();
  assert.equal(session.pendingTimerCount(), 0);
});
