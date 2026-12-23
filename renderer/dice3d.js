'use strict';

/**
 * Контроллер 3D-кубиков: mount(host, sides, value, {size, mini}).
 *
 * Отрисовка уходит в общий Web Worker через OffscreenCanvas; если
 * окружение не поддерживает OffscreenCanvas, Worker или importScripts,
 * всё тихо падает обратно на основной поток (тот же core и
 * requestAnimationFrame). Цикл анимации сам останавливается, кость села:
 * в покое кадров нет.
 *
 * При «уменьшить движение» (системный prefers-reduced-motion, переключатель
 * темы data-motion='off', режим производительности data-perf='on') тяжёлая
 * симуляция пропускается: кость сразу рисуется сидящей на выпавшей грани.
 */
(function (global) {
  const core = global.DnDDice3DCore;
  if (!core) {
    throw new Error('dice3d-core.js должен быть загружен раньше dice3d.js');
  }

  // 4K/Retina не нужен запас выше 1.5: кости мелкие, разница не видна,
  // а пикселей в 1.78 раза меньше.
  const DPR_CAP = 1.5;
  const SKIN_KEY = 'dnd-table.diceSkin';

  function currentSkin() {
    try {
      const id = global.localStorage.getItem(SKIN_KEY);
      return core.SKINS[id] ? id : 'gold';
    } catch {
      return 'gold';
    }
  }

  /** «Уменьшить движение»: системная настройка или внутренний переключатель. */
  function calmMotion() {
    try {
      if (typeof global.matchMedia === 'function'
        && global.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return true;
      }
    } catch { /* matchMedia может отсутствовать в тестах */ }
    const dataset = global.document
      && global.document.documentElement
      && global.document.documentElement.dataset;
    return Boolean(dataset && (dataset.motion === 'off'
      || dataset.perf === 'on'
      || dataset.low === 'on'));
  }

  // --- Общий воркер ---------------------------------------------------------
  // Один воркер на все кости. Если воркер упал или не создался, дальше
  // всё уходит на основной поток.
  let worker = null;
  let workerBroken = false;
  let nextWorkerId = 1;

  // Стук кости о стол: дроссель, чтобы россыпь костей не превращалась
  // в пулемёт.
  let lastHitAt = 0;
  function hitSound(strength) {
    const now = global.performance ? global.performance.now() : Date.now();
    if (now - lastHitAt < 45) return;
    lastHitAt = now;
    if (global.DnDSound && global.DnDSound.play) {
      global.DnDSound.play('diceHit', false, strength);
    }
  }

  function getWorker() {
    if (workerBroken) return null;
    if (worker) return worker;
    try {
      worker = new Worker('dice3d-worker.js', { type: 'classic' });
      // Упавший воркер больше не revive: кости, которые уже рисовались им,
      // застывают на месте, новые уходят на основной поток.
      worker.onerror = () => {
        workerBroken = true;
        worker = null;
      };
      worker.onmessage = (event) => {
        const data = event.data || {};
        if (data.type === 'impact') hitSound(data.s);
      };
    } catch {
      workerBroken = true;
      return null;
    }
    return worker;
  }

  // --- Статическая отрисовка (уменьшить движение) --------------------------
  function mountStatic(host, sides, value, size, mini) {
    const ratio = Math.min(DPR_CAP, global.devicePixelRatio || 1);
    const canvas = global.document.createElement('canvas');
    canvas.className = 'dice3d';
    canvas.width = Math.round(size * ratio);
    canvas.height = Math.round(size * ratio);
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    host.appendChild(canvas);
    const context = canvas.getContext('2d');
    if (!context) return null;

    core.setSkin(currentSkin());
    let current = value ? String(value) : '';
    const shape = core.geometry(Number(sides) || 20);
    const final = core.finalOrientation(shape, 0);

    const redraw = () => {
      core.draw(
        context, shape, size,
        final.ax + (mini ? 0.06 : 0.14),
        final.ay + (mini ? 0.08 : 0.2),
        final.az,
        current, !mini && Boolean(current), 0, 0, 0, 1
      );
    };
    redraw();

    return {
      host,
      sides,
      setValue(next) {
        if (!next) return;
        current = String(next);
        redraw();
      }
    };
  }

  // --- Основной поток (fallback) --------------------------------------------
  function mountMain(host, sides, value, size, mini, delay) {
    const ratio = Math.min(DPR_CAP, global.devicePixelRatio || 1);
    const canvas = global.document.createElement('canvas');
    canvas.className = 'dice3d';
    canvas.width = Math.round(size * ratio);
    canvas.height = Math.round(size * ratio);
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    host.appendChild(canvas);
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    core.setSkin(currentSkin());

    const anim = core.createAnimation({
      context,
      size,
      mini,
      sides,
      value: value || '',
      delay: delay || 0,
      onImpact: hitSound,
      started: global.performance.now(),
      schedule: (cb) => global.requestAnimationFrame(cb),
      cancel: (frame) => global.cancelAnimationFrame(frame),
      // Кость отсоединённой от DOM больше не анимируем.
      isAttached: () => host.isConnected
    });
    anim.start();

    return {
      host,
      sides,
      setValue(next) {
        if (!host.isConnected) return;
        anim.setValue(next);
      }
    };
  }

  // --- Worker + OffscreenCanvas ----------------------------------------------
  function mountWorker(host, sides, value, size, mini, delay) {
    const worker = getWorker();
    if (!worker) return null;
    const ratio = Math.min(DPR_CAP, global.devicePixelRatio || 1);
    const canvas = global.document.createElement('canvas');
    canvas.className = 'dice3d';
    canvas.width = Math.round(size * ratio);
    canvas.height = Math.round(size * ratio);
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    host.appendChild(canvas);
    let offscreen;
    try {
      offscreen = canvas.transferControlToOffscreen();
    } catch {
      canvas.remove();
      return null;
    }
    const id = nextWorkerId;
    nextWorkerId += 1;
    worker.postMessage({
      type: 'mount',
      id,
      canvas: offscreen,
      size,
      mini: Boolean(mini),
      sides: Number(sides) || 20,
      value: value ? String(value) : '',
      delay: delay || 0,
      ratio,
      skin: currentSkin()
    }, [offscreen]);

    return {
      host,
      sides,
      setValue(next) {
        if (!next) return;
        worker.postMessage({ type: 'value', id, value: String(next) });
      }
    };
  }

  function mount(host, sides, value, options) {
    const opts = options || {};
    const size = Number(opts.size) || 96;
    const mini = Boolean(opts.mini);
    const delay = Number(opts.delay) || 0;
    if (calmMotion()) {
      return mountStatic(host, sides, value, size, mini);
    }
    // Worker — путь по умолчанию; любой сбой (нет OffscreenCanvas, нет
    // Worker, упавший воркер) отдаёт кость основному потоку.
    if (global.OffscreenCanvas
      && typeof global.OffscreenCanvas.prototype.transferToImageBitmap === 'function'
      && typeof HTMLCanvasElement !== 'undefined'
      && typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function') {
      const api = mountWorker(host, sides, value, size, mini, delay);
      if (api) return api;
    }
    return mountMain(host, sides, value, size, mini, delay);
  }

  global.DnDDice3D = {
    mount,
    SKINS: core.SKINS,
    setSkin(id) {
      core.setSkin(core.SKINS[id] ? id : 'gold');
    }
  };
}(typeof self !== 'undefined' ? self : window));