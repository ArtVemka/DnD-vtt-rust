// Смоук-тест renderer/dice3d.js вне браузера: canvas и rAF задизенены,
// физика прогоняется по кадрам, проверяется что после setValue число
// действительно доходит до fillText (раньше результат молча терялся).
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const coreSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'dice3d-core.js'), 'utf8');
const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'dice3d.js'), 'utf8');

let clock = 0;
let rafQ = [];

function makeCtx(calls) {
  const store = {};
  return new Proxy(store, {
    get(target, prop) {
      if (prop === 'fillText') return (text) => calls.push(String(text));
      if (prop === 'createRadialGradient' || prop === 'createLinearGradient') {
        return () => ({ addColorStop() {} });
      }
      if (prop in target) return target[prop];
      return () => {};
    },
    set(target, prop, value) { target[prop] = value; return true; }
  });
}

function makeCanvas() {
  const calls = [];
  return {
    className: '',
    width: 0,
    height: 0,
    style: { setProperty() {} },
    getContext: () => makeCtx(calls),
    calls
  };
}

function makeHost() {
  const host = {
    classList: { add() {}, remove() {} },
    innerHTML: '',
    style: { setProperty() {} },
    isConnected: true,
    children: []
  };
  host.appendChild = (child) => { host.children.push(child); return child; };
  return host;
}

global.window = global;
global.performance = { now: () => clock };
global.requestAnimationFrame = (cb) => { rafQ.push(cb); return rafQ.length; };
global.cancelAnimationFrame = () => { rafQ = []; };
global.document = { createElement: () => makeCanvas() };

eval(coreSrc);
eval(src);

function step(frames, ms = 16) {
  for (let i = 0; i < frames; i += 1) {
    clock += ms;
    const queue = rafQ;
    rafQ = [];
    queue.forEach((cb) => cb(clock));
  }
}

const drawn = (host) => (host.children[0] ? host.children[0].calls : []);

// Сценарий 1: mount с пустым значением, результат приходит через 0.7 с.
const hostA = makeHost();
const a = global.DnDDice3D.mount(hostA, 20, '', { size: 168 });
assert(a, 'mount вернул объект');
clock += 700;
a.setValue('17');
step(300);
assert(drawn(hostA).includes('17'), `число 17 не дорисовано: ${drawn(hostA).join(',')}`);

// Сценарий 2: готовое значение сразу с mount.
const hostB = makeHost();
global.DnDDice3D.mount(hostB, 20, '7', { size: 168 });
step(300);
assert(drawn(hostB).includes('7'), `число 7 не дорисовано: ${drawn(hostB).join(',')}`);

// Сценарий 3: без результата кость доводит кадр и останавливается.
const hostC = makeHost();
global.DnDDice3D.mount(hostC, 6, '', { size: 96 });
step(300);
assert(rafQ.length === 0, `без результата анимация не остановилась: ${rafQ.length} кадров в очереди`);

console.log('dice3d smoke: OK');