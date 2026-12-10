// Замер раскладки вкладок правой панели в реальном webview: ширины,
// переполнение .tabs, геометрия кнопок + скриншот панели для vision.
// Запуск: node tools/tab-layout-check.js [путь-к-exe]
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
// Node >= 22: встроенный WebSocket, внешних зависимостей нет.

const EXE = process.argv[2] || path.resolve(__dirname, '..', 'dist', 'DnD-Table-0.2.0-portable', 'DnD Table.exe');
const DEBUG_PORT = 9224;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnd-tabs-check-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findPage() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const t = await (await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json/list')).json();
      const page = t.find((x) => x.type === 'page' && x.webSocketDebuggerUrl);
      if (page) return page;
    } catch {}
    await sleep(250);
  }
  throw new Error('webview devtools did not open');
}

function connectCdp(url) {
  const socket = new WebSocket(url);
  let nextId = 1;
  const pending = new Map();
  socket.onmessage = (event) => {
    const m = JSON.parse(event.data);
    const e = pending.get(m.id);
    if (!e) return;
    pending.delete(m.id);
    if (m.error) e.reject(new Error(m.error.message)); else e.resolve(m.result);
  };
  const ready = new Promise((res, rej) => { socket.onopen = res; socket.onerror = () => rej(new Error('ws error')); });
  return {
    ready,
    send(method, params) {
      const id = nextId++;
      socket.send(JSON.stringify({ id, method, params }));
      return new Promise((res, rej) => pending.set(id, { resolve: res, reject: rej }));
    },
    close: () => socket.close()
  };
}

async function evaluate(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate failed');
  return r.result.value;
}

(async () => {
  const env = {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + DEBUG_PORT,
    DND_DATA: dataDir
  };
  const app = spawn(EXE, [], { env, stdio: 'ignore' });
  try {
    const page = await findPage();
    const cdp = connectCdp(page.webSocketDebuggerUrl);
    await cdp.ready;
    for (let i = 0; i < 60; i += 1) {
      const ready = await evaluate(cdp, "typeof window.desktop !== 'undefined' && typeof desktop.startHost === 'function'");
      if (ready) break;
      await sleep(250);
    }
    const boot = await evaluate(cdp, "(async () => { await desktop.createCampaign('TabsCheck'); return await desktop.startHost(); })()");
    if (!boot || !boot.ok) throw new Error('host start failed: ' + JSON.stringify(boot));

    const measure = await evaluate(cdp, `(() => {
      const tabs = document.querySelector('.tabs');
      const col = document.querySelector('.col--right');
      const btns = [...tabs.querySelectorAll('.tabs__btn')].filter(b => !b.hidden);
      const tabsRect = tabs.getBoundingClientRect();
      const style = getComputedStyle(btns[0]);
      return {
        window: { w: innerWidth, h: innerHeight },
        col: { w: col.getBoundingClientRect().width, right: col.getBoundingClientRect().right },
        tabs: { client: tabs.clientWidth, scroll: tabs.scrollWidth, rect: tabsRect },
        firstBtn: { flex: style.flex, shrink: style.flexShrink, basis: style.flexBasis, minWidth: style.minWidth },
        buttons: btns.map(b => { const r = b.getBoundingClientRect(); return { tab: b.dataset.tab, left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width) }; }),
        overflow: tabs.scrollWidth - tabs.clientWidth,
        cssHasFix: [...document.styleSheets].some(ss => { try { return [...ss.cssRules].some(rule => rule.cssText && rule.cssText.includes('flex: 0 1 auto')); } catch { return false; } })
      };
    })()`);
    console.log(JSON.stringify(measure, null, 2));

    // Скриншот области вкладок
    const rect = await evaluate(cdp, "(() => { const r = document.querySelector('.tabs').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width + 20, height: r.height + 10 }; })()");
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 2 } });
    fs.writeFileSync(path.join(__dirname, '..', 'tabs-check.png'), Buffer.from(shot.data, 'base64'));
    console.log('screenshot saved: tabs-check.png');
    cdp.close();
  } finally {
    try { app.kill(); } catch {}
    await sleep(500);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
