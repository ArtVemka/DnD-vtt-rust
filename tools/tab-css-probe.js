// Какой документ загружен и какие правила .tabs__btn реально действуют.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EXE = process.argv[2] || path.resolve(__dirname, '..', 'dist', 'DnD-Table-0.2.0-portable', 'DnD Table.exe');
const DEBUG_PORT = 9225;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnd-css-probe-'));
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
  throw new Error('devtools did not open');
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
  const ready = new Promise((res, rej) => { socket.onopen = res; socket.onerror = () => rej(new Error('ws')); });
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
  const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + DEBUG_PORT, DND_DATA: dataDir };
  const app = spawn(EXE, [], { env, stdio: 'ignore' });
  try {
    const page = await findPage();
    const cdp = connectCdp(page.webSocketDebuggerUrl);
    await cdp.ready;
    for (let i = 0; i < 60; i += 1) {
      const ready = await evaluate(cdp, "typeof window.desktop !== 'undefined'");
      if (ready) break;
      await sleep(250);
    }
    const info = await evaluate(cdp, `(() => {
      const links = [...document.querySelectorAll('link[rel=stylesheet]')].map(l => l.href);
      const rules = [];
      for (const ss of document.styleSheets) {
        try {
          for (const rule of ss.cssRules) {
            if (rule.selectorText === '.tabs__btn') {
              rules.push({ href: (ss.href || 'inline').split('/').pop(), text: rule.cssText.slice(0, 200) });
            }
          }
        } catch {}
      }
      return { url: location.href, title: document.title, links, rules };
    })()`);
    console.log(JSON.stringify(info, null, 2));
    cdp.close();
  } finally {
    try { app.kill(); } catch {}
    await sleep(500);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
