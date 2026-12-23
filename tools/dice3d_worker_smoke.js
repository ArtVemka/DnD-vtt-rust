'use strict';
// Смоук-тест renderer/dice3d-worker.js вне браузера: importScripts,
// self.onmessage и OffscreenCanvas-контекст задизенены. Проверяется, что
// mount создаёт анимацию, value доходит до fillText, dispose освобождает.
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const coreSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'dice3d-core.js'), 'utf8');
const workerSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'dice3d-worker.js'), 'utf8');

let clock = 0;
let rafQ = [];
const drawn = [];

function makeCtx() {
  const store = {};
  return new Proxy(store, {
    get(target, prop) {
      if (prop === 'fillText') return (text) => drawn.push(String(text));
      if (prop === 'createRadialGradient' || prop === 'createLinearGradient') {
        return () => ({ addColorStop() {} });
      }
      if (prop in target) return target[prop];
      return () => {};
    },
    set(target, prop, value) { target[prop] = value; return true; }
  });
}

const posted = [];
const sandbox = {
  performance: { now: () => clock },
  requestAnimationFrame: (cb) => { rafQ.push(cb); return rafQ.length; },
  cancelAnimationFrame: () => { rafQ = []; },
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id),
  clearTimeout: (id) => clearTimeout(id),
  postMessage: (msg) => posted.push(msg),
  onmessage: null
};
sandbox.self = sandbox;

const importScripts = () => {
  const run = new Function('self', coreSrc);
  run(sandbox);
};
const runWorker = new Function(
  'self', 'importScripts', 'setTimeout', 'setInterval', 'clearInterval', 'clearTimeout',
  workerSrc
);
runWorker(sandbox, importScripts, sandbox.setTimeout, sandbox.setInterval,
  sandbox.clearInterval, sandbox.clearTimeout);

function step(frames, ms = 16) {
  for (let i = 0; i < frames; i += 1) {
    clock += ms;
    const queue = rafQ;
    rafQ = [];
    queue.forEach((cb) => cb(clock));
  }
}

const fakeCanvas = { getContext: () => makeCtx() };

// Сценарий 1: mount без результата, потом value, число должно dojти до fillText.
sandbox.onmessage({ data: { type: 'mount', id: 1, canvas: fakeCanvas, size: 168, sides: 20, value: '', ratio: 1, skin: 'gold' } });
assert(posted.some((m) => m.type === 'mounted' && m.id === 1), 'worker не ответил mounted');
clock += 700;
sandbox.onmessage({ data: { type: 'value', id: 1, value: '17' } });
step(300);
assert(drawn.includes('17'), `число 17 не дорисовано: ${drawn.join(',')}`);
// Кость стучит по столу: воркер сообщает об ударах основному потоку.
assert(posted.some((m) => m.type === 'impact' && m.s > 0), 'удары о стол не доложены');

// Сценарий 2: dispose не роняет воркер и гасит цикл.
sandbox.onmessage({ data: { type: 'dispose', id: 1 } });
step(5);
assert(rafQ.length === 0, `после dispose кадры продолились: ${rafQ.length}`);

// Сценарий 3: mount с готовым значением сразу рисует его.
drawn.length = 0;
sandbox.onmessage({ data: { type: 'mount', id: 2, canvas: fakeCanvas, size: 30, mini: true, sides: 6, value: '4', ratio: 1, skin: 'gold' } });
step(200);
// mini-кость число не рисует, но цикл должен сам остановиться.
assert(rafQ.length === 0, `mini-кость не остановилась: ${rafQ.length} кадров в очереди`);

console.log('dice3d worker smoke: OK');