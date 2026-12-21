/*
 * Читальня — файл-страница. Часть 1: общие мелочи.
 *
 * Все части (01…08) при сборке склеиваются в один скрипт и выполняются
 * по порядку, поэтому то, что объявлено здесь, видно во всех следующих.
 */

// То, что передал распаковщик: версия, модуль PDF.js и вшитые декодеры картинок.
const ENV = window.__chitalnya;
const pdfjs = ENV.pdfjs;

// Короткие обращения к элементам страницы.
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

/*
 * Создаёт элемент: h('button', {class: 'btn', onclick: f}, 'Текст').
 * Свойства: class, text, on<событие>, dataset, остальное — атрибуты.
 * Разметку из строк не собираем нигде: имена файлов и текст документов —
 * чужие данные, они попадают на страницу только как текст.
 */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'text') el.textContent = value;
      else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, value === true ? '' : value);
    }
  }
  for (const kid of kids.flat()) {
    if (kid != null && kid !== false) el.append(kid);
  }
  return el;
}

// ---------- значки ----------
// Рисуются линиями в квадрате 24×24; цвет берётся от текста кнопки.
const ICONS = {
  menu: 'M4 6h16M4 12h16M4 18h16',
  prev: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  minus: 'M5 12h14',
  plus: 'M12 5v14M5 12h14',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13zM15.5 15.5L20 20',
  mark: 'M7 4h10v16l-5-4-5 4z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  close: 'M6 6l12 12M18 6L6 18',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

// ---------- строки и числа ----------

// Имена приводятся к одной форме записи: на диске exFAT «й» и «ё» хранятся
// разложенными на букву и значок, а сравнивать и запоминать нужно одинаково.
const nfc = text => (text || '').normalize('NFC');

// Сортировка «как в Finder»: по-русски, и «№ 2» раньше «№ 10».
const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
const byName = (a, b) => collator.compare(a, b);

// Размер по-человечески, в десятичных единицах, как показывает Finder.
function formatSize(bytes) {
  if (!(bytes >= 0)) return '';
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let value = bytes, unit = 0;
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit++; }
  const text = unit === 0 || value >= 100 ? String(Math.round(value)) : value.toFixed(1).replace('.', ',');
  return text + ' ' + units[unit];
}

// Русское множественное число: plural(5, 'документ', 'документа', 'документов').
function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  const word = a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
  return n + ' ' + word;
}

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// Откладывает вызов, пока события не перестанут сыпаться (ввод, щипок, прокрутка).
function debounce(fn, ms) {
  let timer = 0;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
}

// Не чаще одного вызова на кадр экрана.
function perFrame(fn) {
  let waiting = false;
  return () => {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(() => { waiting = false; fn(); });
  };
}

const pause = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

// ---------- что считается документом и что скрывается ----------

function docKind(name) {
  if (/\.pdf$/i.test(name)) return 'pdf';
  if (/\.djvu?$/i.test(name)) return 'djvu';
  return null;
}

// Служебное в каталоге не показывается: скрытые файлы, папка инструмента копии,
// данные программы для Mac и папки «…служебные файлы».
function isHiddenName(name) {
  const n = nfc(name);
  return n.startsWith('.') || n === '_копия' || n === 'Читальня — данные' || n.endsWith('служебные файлы');
}

// По какому признаку программа узнаёт документ, чтобы вернуть место чтения:
// имя и размер. Путь не годится — на телефоне тот же файл выбирается иначе.
const docKey = (name, size) => nfc(name) + '|' + size;

// ---------- чтение файлов ----------

/*
 * Чтение «с терпением». Файл из iCloud, который ещё не загружен на устройство,
 * может не прочитаться с первого раза: система только начинает его скачивать.
 * Поэтому пробуем четыре раза с паузами; onWait сообщает, что идёт ожидание.
 */
async function readPatiently(read, onWait) {
  let last;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      return await read();
    } catch (err) {
      last = err;
      if (attempt === 4) break;
      if (onWait) onWait(attempt);
      await pause(1500);
    }
  }
  throw last;
}

// Понятное объяснение, почему файл не прочитался.
function explainReadError(err) {
  const name = err && err.name;
  if (name === 'NotReadableError' || name === 'NotFoundError' || name === 'SecurityError' || name === 'AbortError') {
    return 'файл не читается. Если он в iCloud и ещё не загружен на это устройство — откройте его один раз в «Файлах» или выберите через «Открыть файлы»; если на диске — проверьте, что диск подключён';
  }
  return (err && err.message) || 'неизвестная ошибка';
}

// ---------- короткое сообщение внизу экрана ----------
let toastTimer = 0;
function toast(text, ms = 3200) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

// ---------- простое окно с вопросом ----------
// Свой диалог вместо системных prompt/confirm: в программе, добавленной
// на экран «Домой» iPhone, системные окна ввода работают не всегда.
function dialog({ title, text, input, okText = 'Готово', cancelText = 'Отмена', okOnly = false, extraText = null }) {
  return new Promise(resolve => {
    const field = input != null ? h('input', { class: 'text-input', type: 'text', value: input }) : null;
    const close = result => { back.remove(); resolve(result); };
    const box = h('div', { class: 'dialog' },
      h('h2', { text: title }),
      text ? (Array.isArray(text) ? text : [text]).map(t => h('p', { text: t })) : null,
      field,
      h('div', { class: 'dialog-buttons' },
        extraText ? h('button', { class: 'btn', text: extraText, onclick: () => close('extra') }) : null,
        okOnly ? null : h('button', { class: 'btn', text: cancelText, onclick: () => close(null) }),
        h('button', { class: 'btn', text: okText, onclick: () => close(field ? field.value : true) })));
    const back = h('div', { class: 'dialog-back', onclick: e => { if (e.target === back) close(null); } }, box);
    box.addEventListener('keydown', e => {
      if (e.key === 'Enter') close(field ? field.value : true);
      if (e.key === 'Escape') close(null);
      e.stopPropagation();
    });
    document.body.append(back);
    if (field) { field.focus(); field.select(); }
  });
}
