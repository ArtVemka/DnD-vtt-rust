// tools/check-ui.mjs — проверка визуальной системы DnD Table.
// Без зависимостей, только Node. Три проверки:
//   1. Контраст текстовых токенов на поверхностях для всех 16 комбинаций
//      тема×тон. Тёмный тон: >= 4.5:1. Светлый тон: основной текст >= 7:1,
//      второстепенный и мета >= 4.5:1. Провал = выход с кодом 1.
//   2. Число !important вне 10-perf-mode.css (цель: 0; функциональный
//      [hidden] в 01-tokens.css разрешён). Счёт печатается, провал — только
//      с флагом --strict.
//   3. Суммарный размер CSS (цель <= 180 КБ) и размер 08-theme-layer.css
//      (цель <= 40 КБ). Счёт печатается, провал — только с флагом --strict.
//
// Запуск:  node tools/check-ui.mjs [--strict]

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const STYLES_DIR = join('renderer', 'styles');
const STRICT = process.argv.includes('--strict');

// --- WCAG: относительная яркость и контраст -------------------------------

function srgbToLinear(channel) {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex) {
  const value = hex.replace('#', '');
  const full = value.length === 3
    ? value.split('').map((ch) => ch + ch).join('')
    : value;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrast(hexA, hexB) {
  const la = luminance(hexA);
  const lb = luminance(hexB);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

// --- Разбор CSS-блоков ----------------------------------------------------

// Собирает кастомные свойства из блоков вида [data-theme='x'] { ... }.
// Вложенности в этих файлах нет, поэтому разбор по скобкам достаточен.
// Группа selectorPattern занумерована первой, поэтому содержимое блока — match[2].
function collectBlocks(text, selectorPattern) {
  const blocks = [];
  const re = new RegExp(selectorPattern + '\\s*\\{([^}]*)\\}', 'g');
  let match;
  while ((match = re.exec(text)) !== null) {
    const body = match[2];
    const props = {};
    const propRe = /(--[a-z0-9-]+)\s*:\s*([^;]+);/g;
    let prop;
    while ((prop = propRe.exec(body)) !== null) {
      props[prop[1]] = prop[2].trim();
    }
    blocks.push({ selector: match[0].slice(0, match[0].indexOf('{')).trim(), props });
  }
  return blocks;
}

const tokensText = readFileSync(join(STYLES_DIR, '01-tokens.css'), 'utf8');
const studioText = readFileSync(join(STYLES_DIR, '09-theme-studio.css'), 'utf8');

// Тёмные палитры: блоки, объявляющие --bg. Первый (:root, standart) — база.
const darkBlocks = collectBlocks(tokensText, String.raw`\[data-theme='([a-z]+)'\]`)
  .filter((block) => block.props['--bg']);
// Светлые палитры: [data-tone='light'][data-theme='x'] в 09.
const lightBlocks = collectBlocks(studioText, String.raw`\[data-tone='light'\]\[data-theme='([a-z]+)'\]`);

const darkThemes = new Map();
for (const block of darkBlocks) {
  const id = block.selector.match(/\[data-theme='([a-z]+)'\]/)[1];
  if (!darkThemes.has(id)) darkThemes.set(id, {});
  Object.assign(darkThemes.get(id), block.props);
}

const lightThemes = new Map();
for (const block of lightBlocks) {
  const id = block.selector.match(/\[data-theme='([a-z]+)'\]/)[1];
  lightThemes.set(id, { ...darkThemes.get(id), ...block.props });
}

// --- Проверка 1: контраст -------------------------------------------------

const EXPECTED_THEMES = ['standart', 'les', 'magiya', 'okean', 'traktir', 'par', 'parchment', 'cave'];

let contrastFails = 0;
const rows = [];
for (const theme of EXPECTED_THEMES) {
  for (const [tone, palette] of [['dark', darkThemes.get(theme)], ['light', lightThemes.get(theme)]]) {
    if (!palette) {
      console.error(`ОШИБКА: нет палитры ${theme}/${tone}`);
      contrastFails += 1;
      continue;
    }
    const ink = palette['--text'];
    const inkMuted = palette['--text-dim'];
    const inkFaint = palette['--muted'];
    const surfaces = { panel: palette['--surface'], desk: palette['--bg'] };
    const minInk = tone === 'light' ? 7 : 4.5;
    const problems = [];
    for (const [surfaceName, surface] of Object.entries(surfaces)) {
      for (const [tokenName, token, min] of [
        ['--text', ink, minInk],
        ['--text-dim', inkMuted, 4.5],
        ['--muted', inkFaint, 4.5],
      ]) {
        if (!token || !surface || !token.startsWith('#') || !surface.startsWith('#')) continue;
        const ratio = contrast(token, surface);
        if (ratio < min) {
          problems.push(`${tokenName} на ${surfaceName}: ${ratio.toFixed(2)} < ${min}`);
        }
      }
    }
    if (problems.length) contrastFails += 1;
    rows.push({ theme, tone, problems });
  }
}

console.log('Контраст (16 комбинаций тема×тон):');
for (const row of rows) {
  const status = row.problems.length ? 'ПРОВАЛ: ' + row.problems.join('; ') : 'ок';
  console.log(`  ${row.theme.padEnd(10)} ${row.tone.padEnd(5)} ${status}`);
}

// --- Проверка 2: !important -----------------------------------------------

// 10-perf-mode.css выключает эффекты целиком и !important там законен.
// В 01-tokens.css !important стоит только у [hidden] — это функциональный
// слой, его тоже разрешаем.
const IMPORTANT_OK = new Set(['10-perf-mode.css']);
const IMPORTANT_NOTE = {
  '01-tokens.css': 1, // [hidden] { display: none !important }
};

const files = readdirSync(STYLES_DIR).filter((name) => name.endsWith('.css')).sort();
let importantTotal = 0;
const importantByFile = [];
for (const name of files) {
  const text = readFileSync(join(STYLES_DIR, name), 'utf8');
  let count = 0;
  const re = /!important/g;
  while (re.exec(text) !== null) count += 1;
  let violations = count;
  if (IMPORTANT_OK.has(name)) violations = 0;
  else if (IMPORTANT_NOTE[name]) violations = Math.max(0, count - IMPORTANT_NOTE[name]);
  importantTotal += violations;
  if (violations) importantByFile.push(`${name}: ${violations} (всего ${count})`);
}
console.log(`\n!important вне разрешённых мест: ${importantTotal} (цель: 0)`);
for (const line of importantByFile) console.log(`  ${line}`);

// --- Проверка 3: размер CSS ------------------------------------------------

let totalBytes = 0;
let themeLayerBytes = 0;
for (const name of files) {
  const size = statSync(join(STYLES_DIR, name)).size;
  totalBytes += size;
  if (name === '08-theme-layer.css') themeLayerBytes = size;
}
const totalKb = totalBytes / 1024;
const themeKb = themeLayerBytes / 1024;
console.log(`\nРазмер CSS: суммарно ${totalKb.toFixed(1)} КБ (цель <= 180), 08-theme-layer ${themeKb.toFixed(1)} КБ (цель <= 40)`);

// --- Итог ------------------------------------------------------------------

const sizeFails = totalKb > 180 || themeKb > 40;
if (contrastFails) {
  console.error(`\nПРОВАЛ: контраст не проходит у ${contrastFails} комбинаций.`);
  process.exit(1);
}
if (STRICT && (importantTotal > 0 || sizeFails)) {
  console.error('\nПРОВАЛ (--strict): !important или размер CSS вне цели.');
  process.exit(1);
}
if (!STRICT && (importantTotal > 0 || sizeFails)) {
  console.log('\nЗамечание: !important и/или размер CSS пока вне цели (без --strict не валит прогон).');
}
console.log('\nПроверка контраста пройдена.');