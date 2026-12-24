// одноразовый анализ фазы 3: ищет одинаковые правила (селектор+тело) в разных
// файлах и одинаковые селекторы с разными телами. Ничего не правит, только печатает.
const fs = require('fs');
const path = require('path');
const dir = path.resolve(__dirname, '..', 'renderer', 'styles');

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '');
}

// возвращает список блоков верхнего уровня: {selector, body, media}
function parseBlocks(src) {
  const out = [];
  let i = 0;
  const stack = [];
  let buf = '';
  let media = null;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '{') {
      stack.push(media);
      if (buf.trim().startsWith('@media')) {
        media = buf.trim();
      }
      buf = '';
      i += 1;
      continue;
    }
    if (ch === '}') {
      media = stack.pop() || null;
      const selector = buf.trim().replace(/\s+/g, ' ');
      if (selector) out.push({ selector, media, body: bufBody });
      buf = '';
      i += 1;
      continue;
    }
    buf += ch;
    i += 1;
  }
  return out;
}

// проще: рекурсивный разбор парой индексов
function rules(src) {
  const out = [];
  let i = 0;
  let media = null;
  let sel = '';
  while (i < src.length) {
    const open = src.indexOf('{', i);
    if (open === -1) break;
    const head = src.slice(i, open).trim();
    // находим закрытие
    let depth = 1;
    let j = open + 1;
    while (j < src.length && depth > 0) {
      if (src[j] === '{') depth += 1;
      else if (src[j] === '}') depth -= 1;
      j += 1;
    }
    const body = src.slice(open + 1, j - 1);
    if (head.startsWith('@media')) {
      const inner = rules(body);
      for (const r of inner) out.push({ ...r, media: head.replace(/\s+/g, ' ') });
    } else if (head.startsWith('@')) {
      // @keyframes, @page и т.п. — пропускаем целиком
    } else {
      out.push({ selector: head.replace(/\s+/g, ' '), media, body: body.replace(/\s+/g, ' ').trim() });
    }
    i = j;
  }
  return out;
}

const files = fs.readdirSync(dir).filter((f) => f.endsWith('.css')).sort();
const all = [];
for (const f of files) {
  const src = stripComments(fs.readFileSync(path.join(dir, f), 'utf8'));
  for (const r of rules(src)) all.push({ file: f, ...r });
}

// 1. одинаковые selector+body в разных файлах
const byKey = new Map();
for (const r of all) {
  const key = `${r.media || ''}||${r.selector}||${r.body}`;
  if (!byKey.has(key)) byKey.set(key, []);
  byKey.get(key).push(r);
}
let dupBytes = 0;
let dupCount = 0;
for (const [key, list] of byKey) {
  const uniqFiles = new Set(list.map((r) => r.file));
  if (uniqFiles.size > 1) {
    const bytes = key.length + list[0].body.length;
    dupBytes += bytes;
    dupCount += 1;
    console.log('DUP', uniqFiles.has('08-theme-layer.css') || true ? '' : '', list.map((r) => r.file).join(' + '), '::', key.split('||')[1].slice(0, 80));
  }
}
console.log('--- одинаковых правил:', dupCount, 'примерный объём:', Math.round(dupBytes / 1024), 'КБ');

// 2. один селектор в нескольких файлах (кандидаты на дедуп руками)
const bySel = new Map();
for (const r of all) {
  const key = `${r.media || ''}||${r.selector}`;
  if (!bySel.has(key)) bySel.set(key, []);
  bySel.get(key).push(r.file);
}
let multi = 0;
for (const [key, fsList] of bySel) {
  if (new Set(fsList).size > 1) multi += 1;
}
console.log('--- селекторов в нескольких файлах:', multi);