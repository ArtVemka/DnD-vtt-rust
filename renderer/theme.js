'use strict';

/**
 * Темы оформления.
 *
 * Скрипт подключается в head, до подключения стилей: иначе окно на секунду
 * показывало бы стандартную тему и потом дёргалось на выбранную. Отдельный
 * файл, а не код в конце app.js, ещё и потому, что политика безопасности
 * запрещает встроенные скрипты, а окно листа персонажа открывается раньше.
 */

(function initTheme(global) {
  const STORAGE_KEY = 'dnd-table.theme';
  const TONE_KEY = 'dnd-table.tone';
  const FOCUS_KEY = 'dnd-table.focus';
  const MOTION_KEY = 'dnd-table.motion';
  const ACCENT_KEY = 'dnd-table.accents';
  /** Доступность: масштаб, контраст и безопасная для дальтоников палитра. */
  const SCALE_KEY = 'dnd-table.a11yScale';
  const CONTRAST_KEY = 'dnd-table.a11yContrast';
  const COLORBLIND_KEY = 'dnd-table.a11yColorblind';
  /** Производительность: режим «Офисный ПК» без прозрачности и теней. */
  const PERF_KEY = 'dnd-table.perf';
  /** Совсем слабые ПК: к режиму «Офисный ПК» добавляются отключённый свет и анимация костей. */
  const LOW_KEY = 'dnd-table.lowpc';
  /** Плотность интерфейса: «компакт» ужимает отступы и высоты для тесных экранов. */
  const DENSITY_KEY = 'dnd-table.density';
  /** Разрешённые масштабы: ступени выбраны так, чтобы интерфейс не разъезжался. */
  const SCALES = [0.9, 1, 1.15, 1.3];
  const DEFAULT_THEME = 'standart';
  const DEFAULT_TONE = 'dark';

  /**
   * Метаданные тем: подпись, настроение, цвета превью и безопасные акценты.
   *
   * Цвета превью нужны только карточкам в настройках и не являются рабочей
   * палитрой: рабочие токены лежат в 01-tokens.css и 09-theme-studio.css.
   * Акценты подобраны так, чтобы оставаться читаемыми на своей поверхности.
   */
  const THEMES = [
    {
      id: 'parchment',
      label: 'Пергамент',
      note: 'книга правил: бумага, тушь и позолота',
      preview: { bg: '#151009', surface: '#221b11', accent: '#c9a145', text: '#ede3cb' },
      previewLight: { bg: '#efe3c8', surface: '#f9f1dd', accent: '#8a6a12', text: '#2b2115' },
      accents: [
        { label: 'Позолота', color: '#c9a145' },
        { label: 'Сургуч', color: '#b8433a' },
        { label: 'Чернила', color: '#5b7fa6' },
      ],
      accentsLight: [
        { label: 'Позолота', color: '#8a6a12' },
        { label: 'Сургуч', color: '#9a3129' },
        { label: 'Чернила', color: '#3d6aa6' },
      ],
    },
    {
      id: 'standart',
      label: 'Стандартная',
      note: 'ночь, латунь и бирюза',
      preview: { bg: '#0A1216', surface: '#0F1C24', accent: '#2FD6C3', text: '#E7F1EE' },
      previewLight: { bg: '#eef2f8', surface: '#f9fbfe', accent: '#9c4e29', text: '#16202f' },
      accents: [
        { label: 'Бирюза', color: '#2FD6C3' },
        { label: 'Латунь', color: '#C89B3C' },
        { label: 'Морская вода', color: '#58A6C8' }
      ],
      accentsLight: [
        { label: 'Медь', color: '#9c4e29' },
        { label: 'Бронза', color: '#80602a' },
        { label: 'Обожжённая глина', color: '#a34a24' }
      ]
    },
    {
      id: 'les',
      label: 'Лес',
      note: 'мох, хвоя и кора',
      preview: { bg: '#0C110C', surface: '#131B13', accent: '#6fae5a', text: '#E9EFE2' },
      previewLight: { bg: '#eef2e6', surface: '#f8faf1', accent: '#39742d', text: '#1f2a1a' },
      accents: [
        { label: 'Мох', color: '#6fae5a' },
        { label: 'Папоротник', color: '#86c46f' },
        { label: 'Янтарь', color: '#c8b06a' }
      ],
      accentsLight: [
        { label: 'Мох', color: '#39742d' },
        { label: 'Папоротник', color: '#356b2c' },
        { label: 'Янтарь', color: '#7d6420' }
      ]
    },
    {
      id: 'magiya',
      label: 'Магия',
      note: 'индиго, звёзды и золото',
      preview: { bg: '#0E0D15', surface: '#161425', accent: '#9b7ce8', text: '#EAE7F4' },
      previewLight: { bg: '#f1edfa', surface: '#faf8ff', accent: '#6b46c1', text: '#241a38' },
      accents: [
        { label: 'Аметист', color: '#9b7ce8' },
        { label: 'Роза', color: '#ca71b2' },
        { label: 'Сапфир', color: '#6f8fe8' }
      ],
      accentsLight: [
        { label: 'Аметист', color: '#6b46c1' },
        { label: 'Роза', color: '#9c3f82' },
        { label: 'Сапфир', color: '#3f5fb0' }
      ]
    },
    {
      id: 'okean',
      label: 'Океан',
      note: 'глубина, бирюза и пена',
      preview: { bg: '#0A1114', surface: '#0F1D22', accent: '#4ea3c4', text: '#E4F0F2' },
      previewLight: { bg: '#e8f3f5', surface: '#f7fcfd', accent: '#1f6f8b', text: '#15313a' },
      accents: [
        { label: 'Лагуна', color: '#4ea3c4' },
        { label: 'Коралл', color: '#e1806a' },
        { label: 'Глубина', color: '#6bbcd9' }
      ],
      accentsLight: [
        { label: 'Лагуна', color: '#1f6f8b' },
        { label: 'Коралл', color: '#a34a3a' },
        { label: 'Глубина', color: '#145a73' }
      ]
    },
    {
      id: 'traktir',
      label: 'Трактир',
      note: 'дерево, охра и свечи',
      preview: { bg: '#16100A', surface: '#221810', accent: '#d08a3c', text: '#F0E6D8' },
      previewLight: { bg: '#f6ecdc', surface: '#fff8ea', accent: '#945419', text: '#2a1b0e' },
      accents: [
        { label: 'Мёд', color: '#d08a3c' },
        { label: 'Воск', color: '#e0b552' },
        { label: 'Сидр', color: '#cb844e' }
      ],
      accentsLight: [
        { label: 'Мёд', color: '#945419' },
        { label: 'Воск', color: '#7d6218' },
        { label: 'Сидр', color: '#8a4a24' }
      ]
    },
    {
      id: 'par',
      label: 'Стимпанк',
      note: 'латунь, медь и кожа',
      preview: { bg: '#10110C', surface: '#191A12', accent: '#c98a3c', text: '#ECE9DC' },
      previewLight: { bg: '#f2ebdf', surface: '#fbf5ea', accent: '#885816', text: '#2a2117' },
      accents: [
        { label: 'Латунь', color: '#c98a3c' },
        { label: 'Медь', color: '#d18257' },
        { label: 'Патина', color: '#64a6a0' }
      ],
      accentsLight: [
        { label: 'Латунь', color: '#885816' },
        { label: 'Медь', color: '#8a4a2a' },
        { label: 'Патина', color: '#39696f' }
      ]
    },
    {
      id: 'cave',
      label: 'Тёплая пещера',
      note: 'базальт, янтарь и отблеск факела',
      preview: { bg: '#2B1E19', surface: '#16110F', accent: '#D9822B', text: '#F2E3CE' },
      previewLight: { bg: '#efe6d8', surface: '#f7f1e6', accent: '#a35c14', text: '#2b1c10' },
      accents: [
        { label: 'Янтарь', color: '#D9822B' },
        { label: 'Медь', color: '#b8713a' },
        { label: 'Бронза', color: '#a06a2c' }
      ],
      accentsLight: [
        { label: 'Янтарь', color: '#a35c14' },
        { label: 'Медь', color: '#8a4d20' },
        { label: 'Бронза', color: '#80602a' }
      ]
    }
  ];

  const KNOWN = THEMES.map((theme) => theme.id);

  /** @param {string} key @param {string} fallback */
  function read(key, fallback) {
    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : value;
    } catch {
      // При отключённом хранилище (например, в отдельном окне без доступа)
      // просто остаёмся на значении по умолчанию, а не падаем.
      return fallback;
    }
  }

  /** @param {string} key @param {string} value */
  function write(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Выбор просто не переживёт перезапуск — это не повод ломать окно.
    }
  }

  /** Записанная тема или стандартная, если записана незнакомая. */
  function current() {
    const stored = read(STORAGE_KEY, DEFAULT_THEME);
    return KNOWN.includes(stored) ? stored : DEFAULT_THEME;
  }

  /** @returns {'dark'|'light'} */
  function currentTone() {
    return read(TONE_KEY, DEFAULT_TONE) === 'light' ? 'light' : 'dark';
  }

  function focusOn() {
    return read(FOCUS_KEY, 'off') === 'on';
  }

  function motionOn() {
    return read(MOTION_KEY, 'on') !== 'off';
  }

  /** Масштаб интерфейса: 0.9, 1, 1.15 или 1.3. */
  function fontScale() {
    const value = Number(read(SCALE_KEY, '1'));
    return SCALES.includes(value) ? value : 1;
  }

  function contrastOn() {
    return read(CONTRAST_KEY, 'off') === 'on';
  }

  function colorblindOn() {
    return read(COLORBLIND_KEY, 'off') === 'on';
  }

  function perfOn() {
    return read(PERF_KEY, 'off') === 'on';
  }

  function lowOn() {
    return read(LOW_KEY, 'off') === 'on';
  }

  /** @returns {boolean} компактная плотность интерфейса */
  function compactOn() {
    return read(DENSITY_KEY, 'off') === 'on';
  }

  /** @param {string} theme @returns {object[]} */
  function accentChoices(theme) {
    const source = THEMES.find((item) => item.id === theme) || THEMES[0];
    return currentTone() === 'light' ? source.accentsLight : source.accents;
  }

  /** @returns {Record<string,string>} */
  function readAccents() {
    try {
      const parsed = JSON.parse(read(ACCENT_KEY, '{}'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  /** @param {string} theme */
  function accentFor(theme) {
    const value = readAccents()[`${theme}:${currentTone()}`];
    return typeof value === 'string' ? value : '';
  }

  /**
   * Применяет акцент темы как набор переменных. Если акцент не выбран,
   * убирает подстановки и оставляет цвет из темы.
   * @param {string} theme
   */
  function applyAccent(theme) {
    const root = document.documentElement;
    for (const key of ['--accent', '--accent-hover', '--accent-soft', '--accent-ink',
      '--ring', '--wash', '--glow']) {
      root.style.removeProperty(key);
    }
    const color = accentFor(theme);
    if (!color) return;
    const light = currentTone() === 'light';
    root.style.setProperty('--accent', color);
    root.style.setProperty('--accent-hover', light
      ? `color-mix(in srgb, ${color} 82%, #000)`
      : `color-mix(in srgb, ${color} 82%, #fff)`);
    root.style.setProperty('--accent-soft', `color-mix(in srgb, ${color} 18%, transparent)`);
    root.style.setProperty('--accent-ink', light ? '#fff' : '#1f140b');
    root.style.setProperty('--ring', `color-mix(in srgb, ${color} 55%, transparent)`);
    root.style.setProperty('--wash', `color-mix(in srgb, ${color} 9%, transparent)`);
    root.style.setProperty('--glow', `color-mix(in srgb, ${color} 40%, transparent)`);
  }

  /** Собирает все настройки оформления в атрибуты html. */
  function applyState() {
    const root = document.documentElement;
    root.dataset.theme = current();
    root.dataset.tone = currentTone();
    root.dataset.focus = focusOn() ? 'on' : 'off';
    root.dataset.motion = motionOn() ? 'on' : 'off';
    // Масштаб — атрибутом, чтобы CSS не знал про localStorage: так же в окне
    // журнала и листа, где этот файл общий.
    const scale = fontScale();
    if (scale === 1) delete root.dataset.a11yScale;
    else root.dataset.a11yScale = String(scale);
    root.dataset.a11yContrast = contrastOn() ? 'on' : 'off';
    root.dataset.a11yColorblind = colorblindOn() ? 'on' : 'off';
    root.dataset.perf = perfOn() ? 'on' : 'off';
    root.dataset.low = lowOn() ? 'on' : 'off';
    root.dataset.density = compactOn() ? 'compact' : 'comfort';
    applyAccent(current());
  }

  function notify() {
    try {
      global.dispatchEvent(new CustomEvent('dnd-theme-change', {
        detail: {
          theme: current(),
          tone: currentTone(),
          focus: focusOn(),
          motion: motionOn(),
          perf: perfOn(),
          low: lowOn(),
          density: compactOn() ? 'compact' : 'comfort',
        }
      }));
    } catch {
      // Старый контекст без CustomEvent: настройки уже применены.
    }
  }

  /**
   * Переключает тему и запоминает выбор.
   * @param {string} id
   */
  function apply(id) {
    const theme = KNOWN.includes(id) ? id : DEFAULT_THEME;
    write(STORAGE_KEY, theme);
    applyState();
    notify();
    return theme;
  }

  /** @param {'dark'|'light'} tone */
  function setTone(tone) {
    write(TONE_KEY, tone === 'light' ? 'light' : 'dark');
    applyState();
    notify();
  }

  /** @param {boolean} on */
  function setFocus(on) {
    write(FOCUS_KEY, on ? 'on' : 'off');
    applyState();
    notify();
  }

  /** @param {boolean} on */
  function setMotion(on) {
    write(MOTION_KEY, on ? 'on' : 'off');
    applyState();
    notify();
  }

  /** @param {number} scale */
  function setFontScale(scale) {
    const value = Number(scale);
    write(SCALE_KEY, String(SCALES.includes(value) ? value : 1));
    applyState();
    notify();
  }

  /** @param {boolean} on */
  function setContrast(on) {
    write(CONTRAST_KEY, on ? 'on' : 'off');
    applyState();
    notify();
  }

  /** @param {boolean} on */
  function setColorblind(on) {
    write(COLORBLIND_KEY, on ? 'on' : 'off');
    applyState();
    notify();
  }

  /** @param {boolean} on */
  function setPerf(on) {
    write(PERF_KEY, on ? 'on' : 'off');
    applyState();
    notify();
  }

  function setLow(on) {
    write(LOW_KEY, on ? 'on' : 'off');
    applyState();
    notify();
  }

  /** @param {boolean} on */
  function setCompact(on) {
    write(DENSITY_KEY, on ? 'on' : 'off');
    applyState();
    notify();
  }

  /**
   * @param {string} theme
   * @param {string} color пустая строка возвращает цвет темы
   */
  function setAccent(theme, color) {
    const map = readAccents();
    const key = `${theme}:${currentTone()}`;
    if (color) map[key] = color;
    else delete map[key];
    write(ACCENT_KEY, JSON.stringify(map));
    applyAccent(current());
    notify();
  }

  /** @param {string} theme */
  function clearAccent(theme) {
    setAccent(theme, '');
  }

  applyState();

  // Окно листа персонажа открывается отдельным окном и держит свою копию
  // страницы. Событие storage приходит в чужие окна при изменении хранилища,
  // поэтому смена темы, тона и режима в главном окне сразу видна и в листе.
  try {
    const watched = new Set([STORAGE_KEY, TONE_KEY, FOCUS_KEY, MOTION_KEY, ACCENT_KEY,
      SCALE_KEY, CONTRAST_KEY, COLORBLIND_KEY, PERF_KEY, DENSITY_KEY]);
    global.addEventListener('storage', (event) => {
      if (!watched.has(event.key)) return;
      applyState();
      notify();
    });
  } catch {
    // Старый или ограниченный контекст без события storage: тема просто
    // обновится при следующем открытии окна.
  }

  global.DnDTheme = {
    STORAGE_KEY,
    TONE_KEY,
    FOCUS_KEY,
    MOTION_KEY,
    ACCENT_KEY,
    SCALE_KEY,
    CONTRAST_KEY,
    COLORBLIND_KEY,
    PERF_KEY,
    LOW_KEY,
    DENSITY_KEY,
    SCALES,
    DEFAULT_THEME,
    DEFAULT_TONE,
    THEMES,
    current,
    currentTone,
    focusOn,
    motionOn,
    fontScale,
    contrastOn,
    colorblindOn,
    perfOn,
    lowOn,
    compactOn,
    accentFor,
    accentChoices,
    apply,
    setTone,
    setFocus,
    setMotion,
    setFontScale,
    setContrast,
    setColorblind,
    setPerf,
    setLow,
    setCompact,
    setAccent,
    clearAccent
  };
}(window));
