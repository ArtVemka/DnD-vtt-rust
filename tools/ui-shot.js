// Visual check: opens the real table, applies a theme, saves a PNG.
// Usage: node tools/ui-shot.js [theme] [outfile]

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('E:/DnD/node_modules/ws');

const EXE = process.env.DND_DESKTOP_EXE || path.resolve(__dirname, '..', 'target', 'release', 'dnd-desktop.exe');
const PORT = 9224;
const theme = process.argv[2] || 'traktir';
const out = path.resolve(process.argv[3] || path.join(__dirname, '..', 'target', `ui-${theme}.png`));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnd-ui-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function pageTarget() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      if (page) return page;
    } catch {}
    await sleep(250);
  }
  throw new Error('no devtools page');
}

function cdp(url) {
  const socket = new WebSocket(url);
  let id = 1;
  const pending = new Map();
  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  return {
    ready: new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    }),
    send(method, params) {
      const requestId = id++;
      socket.send(JSON.stringify({ id: requestId, method, params }));
      return new Promise((resolve, reject) => pending.set(requestId, { resolve, reject }));
    },
    close: () => socket.close()
  };
}

async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'evaluate failed');
  return result.result.value;
}

(async () => {
  const app = spawn(EXE, [], {
    env: {
      ...process.env,
      DND_DATA: dataDir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`
    },
    stdio: 'ignore'
  });
  let client;
  try {
    const page = await pageTarget();
    client = cdp(page.webSocketDebuggerUrl);
    await client.ready;
    // Отдельная страница приложения (например, ui-gallery.html): не ждём
    // стол и мост, просто навигируемся и снимаем кадр.
    if (process.env.DND_UI_PAGE) {
      await client.send('Page.navigate', { url: process.env.DND_UI_PAGE });
      await sleep(1500);
      // Бут приложения иногда доводит редирект после навигации: для галереи
      // проверяем карточки и навигируемся ещё раз, если страница не доехала.
      if (/ui-gallery/.test(process.env.DND_UI_PAGE)) {
        for (let i = 0; i < 10; i += 1) {
          const gal = await evaluate(client, `document.querySelectorAll('.gal-card').length`);
          if (gal > 0) break;
          await client.send('Page.navigate', { url: process.env.DND_UI_PAGE });
          await sleep(1200);
        }
      }
      const size = (process.env.DND_UI_SIZE || '').split('x').map(Number);
      if (size.length === 2 && size[0] && size[1]) {
        await client.send('Emulation.setDeviceMetricsOverride', {
          width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false
        });
      }
      await sleep(500);
      const shot = await client.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
      console.log(out);
      return;
    }
    for (let i = 0; i < 60; i += 1) {
      const ready = await evaluate(
        client,
        `typeof window.desktop !== 'undefined' && typeof window.DnDTheme !== 'undefined'`
      );
      if (ready) break;
      await sleep(250);
    }

    const size = (process.env.DND_UI_SIZE || '').split('x').map(Number);
    if (size.length === 2 && size[0] && size[1]) {
      await client.send('Emulation.setDeviceMetricsOverride', {
        width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false
      });
    }

    await evaluate(client, `(async () => {
      DnDTheme.apply('${theme}');
      // Тон задаётся явно: localStorage окна переживает запуски (профиль
      // WebView2 не связан с DND_DATA), иначе прошлый прогон подмешивал бы
      // свой тон в этот.
      DnDTheme.setTone('${process.env.DND_UI_TONE || 'dark'}' === 'light' ? 'light' : 'dark');
      document.querySelector('#btn-go-create').click();
    })()`);
    await sleep(400);
    if (process.env.DND_UI_SCENE === 'menu') {
      const menuShot = await client.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(out, Buffer.from(menuShot.data, 'base64'));
      console.log(out);
      return;
    }
    await evaluate(client, `(async () => {
      const input = document.querySelector('#create-name');
      input.value = 'Визуальный тест';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#btn-create-start').click();
    })()`);

    for (let i = 0; i < 80; i += 1) {
      const state = await evaluate(client, `({
        table: document.querySelector('#screen-table').classList.contains('is-active'),
        create: document.querySelector('#screen-create').classList.contains('is-active'),
        status: document.querySelector('#create-status').textContent
      })`);
      if (state.table) break;
      if (i === 40) console.log('waiting:', JSON.stringify(state));
      await sleep(250);
    }
    // Give socket join, panels and fonts a moment to settle.
    await sleep(2500);
    const scene = process.env.DND_UI_SCENE || 'table';
    const actionErrors = await evaluate(client, `(async () => {
      const errors = [];
      try {
        document.querySelectorAll('.col--left > .panel').forEach((panel) => panel.classList.remove('is-collapsed'));
      } catch (error) { errors.push('panels: ' + error.message); }
      try {
        if ('${scene}' === 'dice') {
          const tab = document.querySelector('#tabbtn-dice');
          if (tab) tab.click();
          const dieSide = '${process.env.DND_UI_DIE || 'd20'}'.toLowerCase();
          // Кнопки появляются не сразу: опрашиваем DOM, пока панель не построится.
          // Главная грань подписана числом («20»), остальные — «d6», поэтому
          // сверяемся по title, а не по тексту.
          const sides = dieSide.replace(/^d/i, '');
          const find = () => [...document.querySelectorAll('.dice__quick-btn')]
            .find((item) => item.title === 'Бросить d' + sides);
          let button = find();
          for (let attempt = 0; attempt < 40 && !button; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            button = find();
          }
          if (button) button.click();
          else errors.push('dice: no ' + dieSide + ' button');
        } else if ('${scene}' === 'chat') {
          const tab = document.querySelector('#tabbtn-chat');
          if (tab) tab.click();
        } else if ('${scene}' === 'initiative') {
          const tab = document.querySelector('#tabbtn-initiative');
          if (tab) tab.click();
        } else if ('${scene}' === 'clean') {
          /* Чистый стол: ничего не кликаем, только скриншот раскладки. */
        } else {
          const adventure = document.querySelector('#tabbtn-adventure');
          if (adventure && !adventure.hidden) adventure.click();
          const sound = document.querySelector('.map-sound__toggle');
          if (sound) sound.click();
          else errors.push('sound: no toggle');
        }
      } catch (error) { errors.push('scene: ' + error.message); }
      try {
        DnDTheme.apply('${theme}');
        DnDTheme.setTone('${process.env.DND_UI_TONE || 'dark'}' === 'light' ? 'light' : 'dark');
      } catch (error) { errors.push('theme: ' + error.message); }
      return errors;
    })()`);
    if (actionErrors.length) console.log('ui actions:', actionErrors);
    const wait = Number(process.env.DND_UI_WAIT || 0);
    await sleep(wait > 0 ? wait : (scene === 'dice' ? 2600 : 700));

    if (process.env.DND_UI_EVAL) {
      const extra = await evaluate(client, `(async () => {
        try {
          return JSON.stringify(await (${process.env.DND_UI_EVAL})());
        } catch (error) {
          return 'eval error: ' + error.message;
        }
      })()`);
      console.log('eval:', extra);
    }
    if (process.env.DND_UI_PROBE) {
      const info = await evaluate(client, `(async () => {
        const t = document.querySelector('.col--left .panel__title');
        const s = t ? getComputedStyle(t) : null;
        const panel = t ? t.closest('.panel') : null;
        const ps = panel ? getComputedStyle(panel) : null;
        let update = null;
        try {
          update = await window.desktop.checkForUpdates();
        } catch (error) {
          update = { thrown: String(error) };
        }
        return JSON.stringify({
          html: {
            theme: document.documentElement.dataset.theme,
            tone: document.documentElement.dataset.tone
          },
          text: t ? (t.textContent || '').trim() : null,
          color: s ? s.color : null,
          weight: s ? s.fontWeight : null,
          opacity: s ? s.opacity : null,
          muted: ps ? ps.getPropertyValue('--muted') : null,
          update
        });
      })()`);
      console.log('probe:', info);
    }

    const shotParams = { format: 'png' };
    if (process.env.DND_UI_CLIP) {
      const [x, y, width, height] = process.env.DND_UI_CLIP.split(',').map(Number);
      shotParams.clip = { x, y, width, height, scale: 1 };
    }
    const shot = await client.send('Page.captureScreenshot', shotParams);
    fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
    console.log(out);
  } finally {
    if (client) client.close();
    app.kill();
    await sleep(500);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error('FAIL', error.message);
  process.exitCode = 1;
});
