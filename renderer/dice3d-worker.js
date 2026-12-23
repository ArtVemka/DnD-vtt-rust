'use strict';

/**
 * Worker-отрисовка 3D-кубиков: цикл анимации и рендер живут здесь,
 * основной поток отдаёт им только OffscreenCanvas и команды.
 *
 * Один общий воркер на все кости: сообщения {type: 'mount'|'value'|'dispose'}.
 * Воркер сам останавливает цикл, как только кость села и результат проявился,
 * и сам удаляет завершённый инстанс; «висящих» безрезультатных инстансов
 * не остаётся, поэтому основной поток не тратит кадры и память на мёртвые
 * канвасы.
 *
 * Шрифт: воркер не видит document.fonts, поэтому грузит Cormorant SC сам
 * через FontFace. Путь относительно корня renderer/, так же как в fonts.css.
 */
importScripts('dice3d-core.js');

const core = self.DnDDice3DCore;
if (core && self.FontFace) {
  // latin-700 достаточно: на гранях пишутся только цифры.
  const font = new FontFace('Cormorant SC', 'url(fonts/cormorant-sc-latin-700.woff2)', { weight: '700' });
  font.load().then((loaded) => {
    if (self.fonts) self.fonts.add(loaded);
  }).catch(() => {
    // Нет шрифта — кость отрисует число шрифтом из стек-фолбэка (Georgia).
  });
}

const instances = new Map();
let nextId = 1;

// rAF внутри воркера: если воркер запущен на отдельном потоке без
// CompositedLayer (старые WebView2), кадровый планировщик вернёт undefined,
// и цикл переключится на таймер ~60 Гц.
const schedule = (() => {
  if (typeof self.requestAnimationFrame === 'function') {
    return (cb) => self.requestAnimationFrame(cb);
  }
  return (cb) => setInterval(() => cb(self.performance.now()), 16);
})();

function cancel(frame) {
  if (typeof self.cancelAnimationFrame === 'function') {
    self.cancelAnimationFrame(frame);
  } else {
    clearInterval(frame);
  }
}

self.onmessage = (event) => {
  const data = event.data || {};

  if (data.type === 'mount') {
    const id = nextId;
    nextId += 1;
    const context = data.canvas.getContext('2d');
    if (!context) {
      self.postMessage({ type: 'mounted', id });
      return;
    }
    // Масштаб под DPR закладывает основной поток: канвас уже имеет
    // физический размер size * ratio.
    context.setTransform(data.ratio, 0, 0, data.ratio, 0, 0);
    if (data.skin) core.setSkin(data.skin);

    const anim = core.createAnimation({
      context,
      size: data.size,
      mini: Boolean(data.mini),
      sides: data.sides,
      value: data.value || '',
      delay: Number(data.delay) || 0,
      started: self.performance.now(),
      schedule,
      cancel,
      // Стук кости о стол: основной поток слышит его и проигрывает звук.
      onImpact: (s) => self.postMessage({ type: 'impact', s }),
      // Цикл сам остановился: если результат уже пришёл, инстанс больше не
      // нужен. Если результата ещё нет (сервер молчит), даём ему шесть
      // секунд на опоздание, потом тоже удаляем: кость давно села,
      // анимировать нечего.
      onOver: () => {
        if (anim.hasValue()) {
          instances.delete(id);
        } else {
          setTimeout(() => {
            if (instances.get(id) === anim) instances.delete(id);
          }, 6000);
        }
      }
    });
    instances.set(id, anim);
    anim.start();
    self.postMessage({ type: 'mounted', id });
    return;
  }

  if (data.type === 'value') {
    const anim = instances.get(data.id);
    if (anim) anim.setValue(data.value);
    return;
  }

  if (data.type === 'dispose') {
    const anim = instances.get(data.id);
    if (anim) {
      anim.stop();
      instances.delete(data.id);
    }
  }
};