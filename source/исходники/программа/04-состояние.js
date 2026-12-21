/*
 * Часть 4: память программы — где остановились, закладки, настройки.
 *
 * Страница в браузере не может сама писать на диск, поэтому всё хранится
 * в памяти браузера на этом устройстве (localStorage). Чтобы перенести
 * закладки на другое устройство, есть «Сохранить в файл» и «Загрузить из файла».
 *
 * Запись о документе:
 *   { name, page, zoom, spread, rotation, marks: [{page, title, at}], at }
 * page считается с нуля; at — время последнего открытия (для списка «Недавние»).
 */

const STORE_KEY = 'читальня.состояние.1';

const store = {
  data: { docs: {}, settings: {} },
  memoryOnly: false,       // true, если браузер не дал постоянной памяти (частный режим)

  load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        this.data.docs = parsed.docs || {};
        this.data.settings = parsed.settings || {};
      }
    } catch (err) {
      this.memoryOnly = true;
      console.warn('Читальня: память браузера недоступна, закладки проживут до закрытия страницы', err);
    }
  },

  saveNow() {
    if (this.memoryOnly) return;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(this.data)); }
    catch (err) { this.memoryOnly = true; console.warn('Читальня: не удалось записать состояние', err); }
  },

  // Запись о документе; создаётся при первом обращении.
  doc(key, name) {
    let entry = this.data.docs[key];
    if (!entry) entry = this.data.docs[key] = { name: name || key.split('|')[0], page: 0, marks: [] };
    if (!Array.isArray(entry.marks)) entry.marks = [];
    return entry;
  },

  has(key) { return Object.prototype.hasOwnProperty.call(this.data.docs, key); },

  get settings() { return this.data.settings; },

  // Недавно открытые документы, от самого свежего.
  recent(limit = 8) {
    return Object.entries(this.data.docs)
      .filter(([, entry]) => entry.at)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, limit)
      .map(([key, entry]) => ({ key, ...entry }));
  },

  exportText() {
    return JSON.stringify({ app: 'Читальня', format: 1, saved: new Date().toISOString(), docs: this.data.docs }, null, 1);
  },

  /*
   * Слияние с сохранённым файлом: место чтения берётся более свежее,
   * закладки объединяются (одна страница — одна закладка).
   * Возвращает, сколько документов обновлено.
   */
  importText(text) {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed.docs !== 'object') throw new Error('это не файл закладок Читальни');
    let changed = 0;
    for (const [key, theirs] of Object.entries(parsed.docs)) {
      if (!theirs || typeof theirs !== 'object') continue;
      if (this.mergeDoc(key, theirs)) changed++;
    }
    this.saveNow();
    return changed;
  },

  mergeDoc(key, theirs) {
    const had = this.has(key);
    const mine = this.doc(key, theirs.name);
    let changed = !had;
    if (!had || (theirs.at || 0) > (mine.at || 0)) {
      for (const field of ['page', 'zoom', 'spread', 'rotation', 'at']) {
        if (theirs[field] !== undefined && mine[field] !== theirs[field]) { mine[field] = theirs[field]; changed = true; }
      }
    }
    for (const mark of theirs.marks || []) {
      if (!Number.isInteger(mark.page)) continue;
      const same = mine.marks.find(m => m.page === mark.page);
      if (!same) { mine.marks.push({ page: mark.page, title: mark.title || '', at: mark.at || Date.now() }); changed = true; }
      else if (!same.title && mark.title) { same.title = mark.title; changed = true; }
    }
    mine.marks.sort((a, b) => a.page - b.page);
    return changed;
  },

  /*
   * Файл состояния программы для Mac («Читальня — данные/состояние.json»
   * в папке библиотеки). Там документы названы путём от папки библиотеки,
   * поэтому нужен каталог: pathToKey(path) переводит путь в наш ключ.
   * Так место чтения и закладки, сделанные на Mac, видны и здесь.
   */
  importNative(text, pathToKey) {
    const parsed = JSON.parse(text);
    const stamp = value => typeof value === 'number' ? (value + 978307200) * 1000   // Swift считает секунды от 2001 года
      : typeof value === 'string' ? (Date.parse(value) || 0) : 0;
    const incoming = {};
    for (const [path, state] of Object.entries(parsed['документы'] || {})) {
      const key = pathToKey(nfc(path));
      if (!key) continue;
      incoming[key] = {
        name: nfc(path).split('/').pop(), page: state['страница'] || 0,
        spread: !!state['разворот'], rotation: state['поворот'] || 0, at: stamp(state['открыт']), marks: [],
      };
    }
    for (const mark of parsed['закладки'] || []) {
      const key = pathToKey(nfc(mark['документ'] || ''));
      if (!key) continue;
      incoming[key] = incoming[key] || { name: nfc(mark['документ']).split('/').pop(), marks: [] };
      incoming[key].marks.push({ page: mark['страница'] || 0, title: mark['название'] || '', at: stamp(mark['создана']) || Date.now() });
    }
    let changed = 0;
    for (const [key, theirs] of Object.entries(incoming)) if (this.mergeDoc(key, theirs)) changed++;
    if (changed) this.saveNow();
    return changed;
  },
};

store.save = debounce(() => store.saveNow(), 400);
store.load();
// Перед уходом со страницы записываем сразу: отложенная запись может не успеть.
window.addEventListener('pagehide', () => store.saveNow());
document.addEventListener('visibilitychange', () => { if (document.hidden) store.saveNow(); });

/*
 * Маленькая обёртка над IndexedDB — только чтобы запомнить «ручку» папки
 * библиотеки там, где браузер это умеет (Chrome на компьютере). Тогда
 * при следующем запуске библиотека открывается одним нажатием.
 */
const handleBox = {
  open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('читальня', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('ручки');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  },
  async get(name) {
    try {
      const db = await this.open();
      return await new Promise((resolve, reject) => {
        const request = db.transaction('ручки').objectStore('ручки').get(name);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
    } catch { return null; }
  },
  async set(name, value) {
    try {
      const db = await this.open();
      await new Promise((resolve, reject) => {
        const tx = db.transaction('ручки', 'readwrite');
        tx.objectStore('ручки').put(value, name);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (err) { console.warn('Читальня: папка не запомнена', err); }
  },
};
