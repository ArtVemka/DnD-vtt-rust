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

// Сценарий 4: физика возвращает силу удара и укладывает кость на стол.
const core = global.DnDDice3DCore;
const st = core.createThrowState(false);
let maxHit = 0;
for (let i = 0; i < 600; i += 1) {
  maxHit = Math.max(maxHit, core.stepPhysics(st, 1 / 120, i / 120));
}
assert(maxHit > 1, `ударов не засчитано: ${maxHit}`);
assert(st.height === 0 && st.restAt > 0, 'кость не легла на стол');
core.spawnDust(st, 4);
assert(st.particles.length > 0, 'пыль на ударе не появилась');
for (let i = 0; i < 120; i += 1) core.updateDust(st, 1 / 60);
assert(st.particles.length === 0, `пыль не рассосалась: ${st.particles.length}`);

// Сценарий 5: задержка старта не ломает цикл: кость ждёт и потом бросается.
const hostD = makeHost();
const d = global.DnDDice3D.mount(hostD, 20, '20', { size: 96, delay: 0.3 });
assert(d, 'mount с delay вернул объект');
step(100);
clock += 400;
d.setValue('20');
step(300);
assert(drawn(hostD).includes('20'), `число не дорисовано после delay: ${drawn(hostD).join(',')}`);

// Сценарий 6: у стола есть края: кость отбивается от стенки, а не уносит за
// канвас, и пока скользит по столу, крутится вокруг оси движения.
const w = core.createThrowState(false);
w.x = 0.9;
w.vx = 3;
w.height = 0.5;
w.velocity = 1;
let wallHit = 0;
let flipped = false;
let overWall = false;
for (let i = 0; i < 600; i += 1) {
  const hit = core.stepPhysics(w, 1 / 120, i / 120);
  if (hit > 0) {
    wallHit = hit;
    if (w.vx < 0) flipped = true;
  }
  if (Math.abs(w.x) > 0.95 + 1e-6) overWall = true;
}
assert(wallHit > 0, 'удар о стенку не засчитан');
assert(flipped, 'кость не отбилась от стенки назад');
assert(!overWall, `кость ушла за стенку: ${w.x}`);

const r = core.createThrowState(false);
r.height = 0;
r.velocity = 0;
r.vx = 1.5;
r.x = 0;
r.wz = 0;
for (let i = 0; i < 12; i += 1) core.stepPhysics(r, 1 / 120, i / 120);
assert(r.wz < 0, `нет вращения при скольжении: ${r.wz}`);

console.log('dice3d smoke: OK');