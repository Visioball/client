/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const jsxRuntime = {
  jsx: (type, props) => ({ type, props }),
  jsxs: (type, props) => ({ type, props }),
};
let stateIndex = 0;
const react = {
  useCallback: fn => fn,
  useMemo: fn => fn(),
  useRef: value => ({ current: value }),
  useState: initial => [stateIndex++ === 0 ? 100 : initial, () => {}],
};
const native = {
  PanResponder: { create: handlers => ({ panHandlers: handlers }) },
  StyleSheet: { create: styles => styles },
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
};

function loadComponent(name, imports) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', `${name}.tsx`), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  vm.runInNewContext(js, {
    exports,
    require(moduleName) {
      if (moduleName === 'react') return react;
      if (moduleName === 'react-native') return native;
      if (moduleName === 'react/jsx-runtime') return jsxRuntime;
      if (moduleName in imports) return imports[moduleName];
      throw new Error(`Unexpected import: ${moduleName}`);
    },
  });
  return exports;
}

function findElement(node, type) {
  if (!node || typeof node !== 'object') return null;
  if (node.type === type) return node;
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findElement(child, type);
    if (found) return found;
  }
  return null;
}

test('level control selects individual percentages and both endpoints', () => {
  const { FrequencySlider } = loadComponent('FrequencySlider', {});
  const { LevelControl } = loadComponent('LevelControl', {
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    '@/src/context/ThemeContext': { useTheme: () => ({ theme: {} }) },
    './FrequencySlider': { FrequencySlider },
  });
  const selected = [];
  const completed = [];
  const control = LevelControl({
    label: 'Volume', buttonLabel: 'Mute', icon: 'volume-high', value: 0,
    disabled: false, onToggle() {},
    onValueChange: value => selected.push(value),
    onSlidingComplete: value => completed.push(value),
  });
  const sliderElement = findElement(control, FrequencySlider);
  assert.ok(sliderElement);
  stateIndex = 0;
  const slider = FrequencySlider(sliderElement.props);
  for (const position of [0, 7, 42, 99, 100]) {
    slider.props.onPanResponderGrant({ nativeEvent: { locationX: position } });
    slider.props.onPanResponderRelease(null, { dx: 0, dy: 0 });
  }
  assert.deepEqual(selected, [0, 7, 42, 99, 100]);
  assert.deepEqual(completed, selected);
});
