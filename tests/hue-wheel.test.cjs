const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'hueWheel.ts'), 'utf8');
const wheel = {};
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { exports: wheel, Math });

test('wheel positions map continuously clockwise, including the red seam', () => {
  const { hueFromPosition } = wheel;
  assert.equal(hueFromPosition(125, 0, 250), 0);
  assert.equal(hueFromPosition(250, 125, 250), 90);
  assert.equal(hueFromPosition(125, 250, 250), 180);
  assert.equal(hueFromPosition(0, 125, 250), 270);
  assert.equal(hueFromPosition(123, 0, 250), 359);
  assert.equal(hueFromPosition(127, 0, 250), 1);
  assert.equal(hueFromPosition(125, 125, 250), null);
});

test('wheel starts white and transitions continuously through the rainbow', () => {
  const color = hue => JSON.stringify(wheel.hueColor(hue));
  assert.equal(color(0), '{"r":255,"g":255,"b":255}');
  assert.equal(color(8), color(0));
  assert.equal(color(352), color(0));
  assert.equal(color(14), '{"r":255,"g":128,"b":128}');
  assert.equal(color(20), '{"r":255,"g":0,"b":0}');
  assert.equal(color(180), '{"r":0,"g":255,"b":255}');
  assert.equal(color(340), '{"r":255,"g":0,"b":0}');
  assert.equal(color(346), '{"r":255,"g":128,"b":128}');
});
/* global __dirname */
