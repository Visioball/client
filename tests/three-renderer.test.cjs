/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function loadRenderer(platform) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'configureThreeNativeRenderer.ts'), 'utf8');
  const exportsObject = {};
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, {
    exports: exportsObject,
    require(name) {
      if (name === 'react-native') return { Platform: { OS: platform } };
      throw new Error(`Unexpected import: ${name}`);
    },
    Set,
  });
  return exportsObject.configureThreeNativeRenderer;
}

test('browser WebGL keeps its native context and pixel operations', () => {
  const configure = loadRenderer('web');
  const loseContext = () => {};
  const getExtension = () => ({ loseContext });
  const pixelStorei = () => {};
  const context = { getExtension, pixelStorei };
  configure({ gl: { getContext: () => context } });
  assert.equal(context.getExtension, getExtension);
  assert.equal(context.pixelStorei, pixelStorei);
  assert.equal(context.getExtension().loseContext, loseContext);
});

test('native Expo GL still ignores unsupported pixel-store operations', () => {
  const configure = loadRenderer('ios');
  const calls = [];
  const context = {
    UNPACK_FLIP_Y_WEBGL: 1,
    pixelStorei: (...args) => calls.push(args),
    getExtension: () => null,
  };
  configure({ gl: { getContext: () => context } });
  context.pixelStorei(1, true);
  context.pixelStorei(2, false);
  assert.deepEqual(calls, [[2, false]]);
  assert.equal(typeof context.getExtension('WEBGL_lose_context').loseContext, 'function');
});
