/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'latestValueSender.ts'), 'utf8');
const exportsObject = {};
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: exportsObject, AbortController, Date, setTimeout });
const { LatestValueSender } = exportsObject;

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('coalesces slider changes while a write is in flight and confirms the last value', async () => {
  const firstWrite = deferred();
  const settled = deferred();
  const sent = [];
  const confirmed = [];
  const sender = new LatestValueSender({
    async send(value) {
      sent.push(value);
      if (value === 10) await firstWrite.promise;
    },
    async confirm(value) { confirmed.push(value); },
    onSettled(value) { settled.resolve(value); },
    onError(error) { settled.resolve(error); },
  });
  sender.request(10);
  sender.request(20);
  sender.request(30);
  firstWrite.resolve();
  assert.equal(await settled.promise, 30);
  assert.deepEqual(sent, [10, 30]);
  assert.deepEqual(confirmed, [30]);
});

test('a new value interrupts an older confirmation without blocking the next write', async () => {
  const confirming = deferred();
  const settled = deferred();
  const sent = [];
  const sender = new LatestValueSender({
    async send(value) { sent.push(value); },
    confirm(value, signal) {
      if (value !== 10) return Promise.resolve();
      confirming.resolve();
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('cancelled')));
      });
    },
    onSettled(value) { settled.resolve(value); },
    onError(error) { settled.resolve(error); },
  });
  sender.request(10);
  await confirming.promise;
  sender.request(50);
  assert.equal(await settled.promise, 50);
  assert.deepEqual(sent, [10, 50]);
});

test('reports write failures and discards queued values after disposal', async () => {
  const failed = deferred();
  const sender = new LatestValueSender({
    async send() { throw new Error('write failed'); },
    async confirm() { assert.fail('must not confirm failed writes'); },
    onSettled() { assert.fail('must not settle failed writes'); },
    onError(error, hasPendingValue) { failed.resolve([error.message, hasPendingValue]); },
  });
  sender.request(10);
  assert.deepEqual(await failed.promise, ['write failed', false]);

  const write = deferred();
  const sent = [];
  const stopped = new LatestValueSender({
    async send(value) { sent.push(value); await write.promise; },
    async confirm() { assert.fail('disposed sender must not confirm'); },
    onSettled() { assert.fail('disposed sender must not settle'); },
    onError() { assert.fail('disposed sender must not report errors'); },
  });
  stopped.request(10);
  stopped.request(20);
  stopped.dispose();
  write.resolve();
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.deepEqual(sent, [10]);
});
