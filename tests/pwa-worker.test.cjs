const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function worker() {
  const handlers = {};
  const deleted = [];
  const added = [];
  const cached = new Map([['/index.html', 'home'], ['/scan.html', 'scan'], ['/_expo/app.js', 'script'], ['/assets/%40expo/font.ttf', 'font']]);
  const cache = {
    addAll: async (files) => { added.push(...files); },
    match: async (file) => cached.get(file),
  };
  const context = {
    self: { location: { origin: 'https://visioball.test' }, addEventListener: (type, handler) => { handlers[type] = handler; } },
    caches: {
      open: async () => cache,
      keys: async () => ['visioball-old', 'visioball-build', 'another-app'],
      delete: async (key) => { deleted.push(key); },
    },
    fetch: async () => { throw new Error('network offline'); },
    URL,
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'service-worker.js'), 'utf8')
    .replace('__BUILD_HASH__', '"build"')
    .replace('__PRECACHE_FILES__', JSON.stringify([...cached.keys()]));
  vm.runInNewContext(source, context);
  return { handlers, added, deleted };
}

test('precache and activation preserve other apps', async () => {
  const { handlers, added, deleted } = worker();
  let work;
  handlers.install({ waitUntil: (promise) => { work = promise; } });
  await work;
  assert.deepEqual(added, ['/index.html', '/scan.html', '/_expo/app.js', '/assets/%40expo/font.ttf']);
  handlers.activate({ waitUntil: (promise) => { work = promise; } });
  await work;
  assert.deepEqual(deleted, ['visioball-old']);
});

test('offline navigation and assets use cached export, not API requests', async () => {
  const { handlers } = worker();
  async function request(url, mode = 'navigate', method = 'GET') {
    let response;
    handlers.fetch({ request: { url, mode, method }, respondWith: (promise) => { response = promise; } });
    return response ? await response : undefined;
  }
  assert.equal(await request('https://visioball.test/'), 'home');
  assert.equal(await request('https://visioball.test/scan?source=home'), 'scan');
  assert.equal(await request('https://visioball.test/_expo/app.js', 'no-cors'), 'script');
  assert.equal(await request('https://visioball.test/assets/@expo/font.ttf', 'no-cors'), 'font');
  assert.equal(await request('https://visioball.test/games', 'cors'), undefined);
  assert.equal(await request('https://other.test/scan'), undefined);
  assert.equal(await request('https://visioball.test/scan', 'navigate', 'POST'), undefined);
});
