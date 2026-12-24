// Дымовая регрессия стола: создаёт кампанию, делает три правки фишки,
// откатывает три undo и сверяет сериализованное состояние байт-в-байт,
// затем redo и снова undo. Завершающий код 0 — всё сошлось.
// Usage: node tools/ui-smoke.mjs

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('E:/DnD/node_modules/ws');

const EXE = process.env.DND_DESKTOP_EXE || path.resolve(__dirname, '..', 'target', 'release', 'dnd-desktop.exe');
const PORT = 9226;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dnd-smoke-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Срез снимка, который восстанавливает undo-стек (те же ключи, что
// current_snapshot на сервере).
const SLICE = ['maps', 'tokens', 'initiative', 'journal', 'journalEntries',
  'inventory', 'inventoryCoins', 'gameTime', 'calendarMonths',
  'calendarEvents', 'activeMap', 'activeMapId'];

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
  if (result.exceptionDetails) {
    const d = result.exceptionDetails;
    throw new Error((d.exception && d.exception.description) || d.text || 'evaluate failed');
  }
  return result.result.value;
}

async function waitFor(client, expression, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await safeEval(client, expression);
    if (value) return value;
    await sleep(250);
  }
  throw new Error('timeout waiting: ' + expression.slice(0, 60));
}

// Отладка: ловим не-сериализуемые значения, чтобы цепочка не рвала прогон.
async function safeEval(client, expression) {
  try {
    return await evaluate(client, expression);
  } catch (error) {
    throw new Error('eval failed: ' + expression.slice(0, 80) + ' :: ' + error.message);
  }
}

const sliceExpr = `(function (state) { const K = ${JSON.stringify(SLICE)};
  return JSON.stringify(K.map((key) => [key, state[key] ?? null])); })`;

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
  let failed = false;
  try {
    const page = await pageTarget();
    client = cdp(page.webSocketDebuggerUrl);
    await client.ready;

    // Кампания через интерфейс, как в ui-shot.
    await waitFor(client, `typeof window.desktop !== 'undefined' && !!document.querySelector('#btn-go-create')`);
    await evaluate(client, `document.querySelector('#btn-go-create').click()`);
    await sleep(400);
    await evaluate(client, `(() => {
      const input = document.querySelector('#create-name');
      input.value = 'Smoke';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#btn-create-start').click();
      return true;
    })()`);
    await waitFor(client, `document.querySelector('#screen-table') && document.querySelector('#screen-table').classList.contains('is-active')`, 30000);
    await waitFor(client, `!!(window.__dnd && window.__dnd.state && window.__dnd.socket)`);
    await sleep(1000);

    // Фишка для правок: createToken без ack, ждём её в снимке.
    await evaluate(client, `(() => { window.__dnd.socket.emit('createToken', { name: 'Smoke-фишка' }); return 1; })()`);
    const tokenId = await waitFor(client, `(() => {
      const tokens = (window.__dnd.state && window.__dnd.state.tokens) || [];
      return tokens.length ? tokens[tokens.length - 1].id : null;
    })()`);
    await sleep(500);

    const baseline = await evaluate(client, `${sliceExpr}(window.__dnd.state)`);

    // Три правки: перемещения фишки.
    for (const step of [1, 2, 3]) {
      await evaluate(client, `(() => { window.__dnd.socket.emit('moveToken', { tokenId: ${JSON.stringify(tokenId)}, x: ${step}, y: ${step}, final: true }); return 1; })()`);
      await sleep(400);
    }
    const afterEdits = await evaluate(client, `${sliceExpr}(window.__dnd.state)`);
    if (afterEdits === baseline) throw new Error('правки не дошли до снимка');

    // Три отката: состояние должно сойтись байт-в-байт.
    for (let step = 0; step < 3; step += 1) {
      await evaluate(client, `(() => new Promise((resolve) => {
        window.__dnd.socket.emit('undoDmAction', {}, () => resolve(1));
      }))()`);
      await sleep(500);
    }
    const afterUndos = await evaluate(client, `${sliceExpr}(window.__dnd.state)`);
    if (afterUndos !== baseline) throw new Error('undo не вернул исходное состояние');
    const undoDisabled = await evaluate(client, `document.querySelector('#btn-undo').disabled`);
    if (!undoDisabled) throw new Error('кнопка Отменить не заблокировалась на пустом стеке');
    const redoEnabled = await evaluate(client, `!document.querySelector('#btn-redo').disabled`);
    if (!redoEnabled) throw new Error('кнопка Вернуть не включилась после undo');

    // Redo возвращает правки, undo снова откатывает.
    await evaluate(client, `(() => new Promise((resolve) => {
      window.__dnd.socket.emit('redoDmAction', {}, () => resolve(1));
    }))()`);
    await sleep(500);
    const afterRedo = await evaluate(client, `${sliceExpr}(window.__dnd.state)`);
    if (afterRedo !== afterEdits) throw new Error('redo не вернул состояние после правок');
    await evaluate(client, `(() => new Promise((resolve) => {
      window.__dnd.socket.emit('undoDmAction', {}, () => resolve(true));
    }))()`);
    await sleep(500);
    const finalState = await evaluate(client, `${sliceExpr}(window.__dnd.state)`);
    if (finalState !== baseline) throw new Error('финальный undo не вернул исходное состояние');

    console.log('SMOKE OK: 3 правки → 3 undo → redo → undo, состояние сошлось');
  } catch (error) {
    failed = true;
    console.error('SMOKE FAIL:', error.message);
  } finally {
    if (client) client.close();
    app.kill();
    await sleep(500);
    fs.rmSync(dataDir, { recursive: true, force: true });
    process.exit(failed ? 1 : 0);
  }
})();