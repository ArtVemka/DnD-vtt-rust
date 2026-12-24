'use strict';

/**
 * Командная палитра (бэклог P0-1): единое поле поверх стола, Ctrl+K.
 *
 * Модуль не знает про игру: app.js передаёт список команд через init(),
 * каждая команда — { id, title, keywords, dmOnly, run }. Фильтр грубый и
 * быстрый: все слова запроса должны влезть в заголовок или ключевые слова,
 * поэтому «тема магия» находит «Тема: Магия», а «начать бой» — «Начать бой».
 */

(function (global) {
  let root = null;
  let input = null;
  let list = null;
  let commands = [];
  let filtered = [];
  let activeIndex = 0;

  const MAX_ROWS = 12;

  function norm(text) {
    return String(text || '').toLowerCase().replace(/ё/g, 'е');
  }

  function isTyping(target) {
    return Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
      || target.tagName === 'SELECT' || target.isContentEditable));
  }

  function filter(query) {
    const words = norm(query).split(/\s+/).filter(Boolean);
    const visible = commands.filter((command) => !command.visible || command.visible());
    if (!words.length) return visible.slice(0, MAX_ROWS);
    return visible.filter((command) => {
      const haystack = norm(`${command.title} ${(command.keywords || []).join(' ')}`);
      return words.every((word) => haystack.includes(word));
    }).slice(0, MAX_ROWS);
  }

  function render() {
    list.innerHTML = '';
    filtered.forEach((command, index) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'cmd-palette__row';
      row.id = `cmd-palette-row-${index}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(index === activeIndex));
      const title = document.createElement('span');
      title.className = 'cmd-palette__title';
      title.textContent = command.title;
      row.appendChild(title);
      if (command.keywords && command.keywords.length) {
        const hint = document.createElement('span');
        hint.className = 'cmd-palette__hint';
        hint.textContent = command.keywords.slice(0, 3).join(' · ');
        row.appendChild(hint);
      }
      row.addEventListener('click', () => activate(index));
      row.addEventListener('mousemove', () => {
        if (activeIndex !== index) {
          activeIndex = index;
          syncActive();
        }
      });
      list.appendChild(row);
    });
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'cmd-palette__empty';
      empty.textContent = 'Ничего не найдено';
      list.appendChild(empty);
    }
    syncActive();
  }

  function syncActive() {
    [...list.children].forEach((row, index) => {
      if (row.className.includes('cmd-palette__row')) {
        row.classList.toggle('is-active', index === activeIndex);
        row.setAttribute('aria-selected', String(index === activeIndex));
      }
    });
    const row = list.children[activeIndex];
    if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
  }

  function activate(index) {
    const command = filtered[index];
    if (!command) return;
    close();
    command.run();
  }

  function onInput() {
    filtered = filter(input.value);
    activeIndex = 0;
    render();
  }

  function onKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!filtered.length) return;
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      activeIndex = (activeIndex + delta + filtered.length) % filtered.length;
      syncActive();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      activate(activeIndex);
    }
  }

  let restoreFocusEl = null;

  function open() {
    if (!root) return;
    // Фокус возвращаем на прежний элемент: Esc и клик по подложке закрывают
    // палитру, и клавиатурный пользователь не должен терять позицию.
    if (root.hidden) restoreFocusEl = document.activeElement;
    root.hidden = false;
    input.value = '';
    filtered = filter('');
    activeIndex = 0;
    render();
    input.focus();
    input.select();
  }

  function close() {
    if (!root) return;
    root.hidden = true;
    if (restoreFocusEl && document.contains(restoreFocusEl)) restoreFocusEl.focus();
    restoreFocusEl = null;
  }

  function isOpen() {
    return Boolean(root && !root.hidden);
  }

  function init(listOfCommands) {
    commands = listOfCommands;
    root = document.getElementById('cmd-palette');
    if (!root) return;
    input = document.getElementById('cmd-palette-input');
    list = document.getElementById('cmd-palette-list');
    input.addEventListener('input', onInput);
    input.addEventListener('keydown', onKey);
    root.querySelector('.cmd-palette__backdrop').addEventListener('click', close);
    // Глобальный Ctrl+K живёт в app.js, здесь только закрытие по Esc, когда
    // фокус ушёл с поля (например, кликом по подложке).
  }

  global.DnDPalette = { init, open, close, isOpen, isTyping };
}(window));