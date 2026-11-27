/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function loadModule(relativePath, imports, globals = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8');
  const code = ts.transpileModule(source, {
    fileName: relativePath,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports,
    require(name) {
      if (!(name in imports)) throw new Error(`Unexpected import: ${name}`);
      return imports[name];
    },
    ...globals,
  });
  return exports;
}

test('server games select audio using the connected ball catalog, not fixed indices', async () => {
  const { decodeAudioCatalog } = loadModule('src/services/communicationProtocol.ts', {});
  const AUDIO_MODES = decodeAudioCatalog(new TextEncoder().encode(JSON.stringify({
    version: 1,
    modes: [
      { index: 4, name: 'Hedwigs Theme', type: 'wav' },
      { index: 0, name: 'Musicbox', type: 'sf2' },
      { index: 2, name: 'Xylophone', type: 'sf2' },
      { index: 1, name: 'Piano', type: 'sf2' },
      { index: 3, name: 'Fireball', type: 'wav' },
      { index: 5, name: 'Synth', type: 'synth' },
    ],
  })));
  const commands = [];
  const lightUpdates = [];
  const games = AUDIO_MODES.map(mode => ({
    id: mode.id,
    title: mode.title,
    definition: {
      audioType: mode.id,
      volume: 20,
      light: { type: 'static', status: true, intensity: 64, color: { r: 255, g: 0, b: 0 } },
    },
  }));
  const service = loadModule('src/services/gameService.ts', {
    'react-native': { Platform: { OS: 'web' } },
    './bluetoothService': {
      getBluetoothSessionSnapshot() { return { audioModes: AUDIO_MODES }; },
      async selectBallAudioMode(index) { commands.push(`MODE:${index}`); },
      async sendCommandToBall(command) { commands.push(command); },
      async sendLightConfiguration(color, intensity) { lightUpdates.push({ color, intensity }); },
    },
  }, {
    URL, AbortController, setTimeout, clearTimeout,
    fetch: async () => ({ ok: true, async json() { return games; } }),
    process: { env: {} },
  });
  const fetched = await service.fetchGames('https://example.test');
  assert.equal(fetched.length, AUDIO_MODES.length);
  for (let index = 0; index < AUDIO_MODES.length; index += 1) {
    assert.equal(await service.startGame(fetched[index]), index);
    assert.deepEqual(commands.splice(0), [AUDIO_MODES[index].command, 'VOL:20', 'PLAY']);
  }
  assert.equal(lightUpdates.length, AUDIO_MODES.length);
  await assert.rejects(service.startGame({ ...games[0], definition: { ...games[0].definition, audioType: 'unknown' } }));
});

test('audio catalog rejects unsupported types, versions and duplicate selections', () => {
  const { decodeAudioCatalog } = loadModule('src/services/communicationProtocol.ts', {});
  const decode = modes => decodeAudioCatalog(new TextEncoder().encode(JSON.stringify({ version: 1, modes })));
  assert.throws(() => decode([{ index: 0, name: 'Test', type: 'mp3' }]), /Invalid/);
  assert.throws(() => decode([
    { index: 0, name: 'Piano', type: 'sf2' }, { index: 0, name: 'Fireball', type: 'wav' },
  ]), /Invalid/);
  assert.throws(() => decode([
    { index: 0, name: 'Piano', type: 'sf2' }, { index: 1, name: 'Piano', type: 'sf2' },
  ]), /Duplicate/);
  assert.throws(() => decodeAudioCatalog(new TextEncoder().encode('{"version":2,"modes":[]}')), /unsupported/);
});
