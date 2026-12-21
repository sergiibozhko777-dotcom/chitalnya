/*
 * Часть 8: запуск — открытие документов, кнопки, клавиши, меню.
 */

const appEl = $('#app');

const app = {
  doc: null,          // открытый документ
  state: null,        // его запись в памяти программы (место чтения, закладки)
  entry: null,        // его запись в каталоге, если открыт из каталога
  token: 0,           // растёт при каждом открытии: опоздавшее открытие отменяется

  // ---------- открытие ----------

  async openEntry(entry) {
    const token = ++this.token;
    this.loading('Открывается «' + entry.name + '»…');
    let blob;
    try {
      blob = await entry.getBlob();
    } catch (err) {
      this.loading(null);
      toast('Файл «' + entry.name + '» не прочитался. Возможно, диск отключён.');
      console.warn(err);
      return false;
    }
    if (token !== this.token) return false;
    return this.openBlob(blob, entry.name, entry, token);
  },

  async openBlob(blob, name, entry = null, token = ++this.token) {
    name = nfc(name);
    this.loading('Открывается «' + name + '»…');
    let doc;
    try {
      doc = await openDocument(blob, name);
    } catch (err) {
      console.warn(err);
      if (token === this.token) {
        this.loading(null);
        toast('«' + name + '» не открылся: ' + (err && err.message || 'неизвестная ошибка'), 6000);
      }
      return false;
    }
    if (token !== this.token) { doc.close(); return false; }
    this.closeDoc();

    const key = docKey(name, blob.size);
    if (entry) {
      // Данные программы для Mac могли лечь под временным именем «путь|…»
      // (когда размер файла ещё не был известен) — переносим под настоящий ключ.
      const alias = 'путь|' + entry.path;
      if (store.has(alias)) { store.mergeDoc(key, store.data.docs[alias]); delete store.data.docs[alias]; }
    }
    const state = store.doc(key, name);
    state.name = name;
    state.at = Date.now();
    if (entry) state.path = entry.path;
    if (!(state.page >= 0) || state.page >= doc.pageCount) state.page = 0;

    this.doc = doc;
    this.state = state;
    this.entry = entry;
    appEl.classList.remove('no-doc');
    const title = name.replace(/\.(pdf|djvu?)$/i, '');
    $('#title').textContent = title;
    document.title = title + ' — Читальня';
    $('#scrub').max = String(doc.pageCount);
    await viewer.show(doc, state);
    library.setCurrent(entry);
    panels.onDocument();
    panels.onPage(viewer.current);
    this.updateMenu();
    this.loading(null);
    store.save();
    renderRecent();
    this.closeSideIfNarrow();
    view.focus({ preventScroll: true });
    return true;
  },

  closeDoc() {
    if (!this.doc) return;
    this.saveView();
    const old = this.doc;
    this.doc = null;
    this.state = null;
    this.entry = null;
    searcher.reset();
    thumbs.reset();
    outlinePanel.reset();
    viewer.clear();
    try { old.close(); } catch (err) { console.warn(err); }
  },

  openRecent(item) {
    const entry = library.find(item);
    if (entry) return this.openEntry(entry);
    toast('Чтобы открыть «' + item.name + '», выберите папку или файл: сама страница диск не видит.', 5000);
  },

  // Запомнить, где остановились (вызывается при каждой смене страницы и вида).
  saveView() {
    if (!this.state || !viewer.doc) return;
    this.state.page = viewer.current;
    this.state.zoom = viewer.zoom;
    this.state.spread = viewer.spread;
    this.state.rotation = viewer.rotation;
    store.save();
  },

  // ---------- выбор папки и файлов ----------

  async pickFolder() {
    // «Ручка» папки есть в Chrome на компьютере; там же страница, открытая
    // с диска, может запомнить папку. В остальных случаях — обычное окно выбора.
    if (typeof window.showDirectoryPicker === 'function') {
      try {
        const handle = await window.showDirectoryPicker({ id: 'chitalnya', mode: 'read' });
        await this.useHandle(handle);
        handleBox.set('библиотека', handle);
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        console.warn('Читальня: выбор папки через «ручку» не удался, открываю обычное окно', err);
      }
    }
    $('#pick-folder').click();
  },

  async useHandle(handle) {
    this.loading('Читаю папку «' + handle.name + '»…');
    try {
      const count = await library.loadHandle(handle, n => this.loading('Читаю папку «' + handle.name + '»: документов ' + n + '…'));
      this.afterLibrary(count);
    } catch (err) {
      console.warn(err);
      toast('Папка не прочиталась: ' + (err && err.message || 'ошибка'), 5000);
    } finally {
      this.loading(null);
    }
  },

  async takeFiles(input) {
    const files = Array.from(input.files || []);
    input.value = '';                          // чтобы тот же выбор можно было повторить
    if (!files.length) return;
    this.loading('Разбираю выбранное…');
    try {
      const count = await library.loadFiles(files);
      this.afterLibrary(count);
    } finally {
      this.loading(null);
    }
  },

  // После загрузки списка: один документ открываем сразу, несколько — показываем каталог.
  afterLibrary(count) {
    renderRecent();
    if (!count) { toast('В выбранном нет ни PDF, ни DjVu.'); this.setSide(true); panels.setTab('catalog'); return; }
    if (count === 1) { this.openEntry(library.entries[0]); return; }
    this.setSide(true);
    panels.setTab('catalog');
    toast(library.title + ': ' + plural(count, 'документ', 'документа', 'документов'));
  },

  // ---------- вид окна ----------

  setSide(open) {
    appEl.classList.toggle('side-closed', !open);
    if (!narrowScreen.matches) { store.settings.side = open; store.save(); }
    if (open) panels.setTab(panels.tab);
  },

  closeSideIfNarrow() { if (narrowScreen.matches) this.setSide(false); },

  toggleReading(force) {
    if (!this.doc) return;
    const on = force != null ? force : !appEl.classList.contains('reading');
    appEl.classList.toggle('reading', on);
    $('#btn-exit-reading').hidden = !on;
    $('#menu').hidden = true;
  },

  setColor(mode) {
    viewer.setColor(mode);
    store.settings.color = mode;
    store.save();
    this.updateMenu();
  },

  updateMenu() {
    const color = store.settings.color || 'normal';
    for (const button of $$('#seg-color button')) button.classList.toggle('on', button.dataset.color === color);
    $('#m-spread').classList.toggle('on', viewer.spread);
    for (const id of ['m-spread', 'm-rotate', 'm-reading', 'm-fit-width', 'm-fit-page', 'm-zoom-in', 'm-zoom-out']) $('#' + id).disabled = !this.doc;
  },

  loading(text) {
    $('#loading').hidden = !text;
    if (text) $('#loading .loading-box').textContent = text;
  },

  async askPage() {
    if (!this.doc) return;
    const answer = await dialog({ title: 'Перейти к странице', text: 'Всего страниц: ' + this.doc.pageCount, input: String(viewer.current + 1), okText: 'Перейти' });
    const page = parseInt(answer, 10);
    if (page >= 1) viewer.goTo(page - 1);
  },

  async about() {
    const answer = await dialog({
      title: 'Читальня ' + ENV.version, okOnly: true, okText: 'Закрыть', extraText: 'Проверить устройство',
      text: [
        'Программа для чтения PDF и DjVu в одном файле. Работает без интернета; документы никуда не отправляются.',
        'Внутри — открытые библиотеки: PDF.js (Mozilla, лицензия Apache 2.0), DjVu.js (RussCoder, лицензия GNU GPL 2), декодеры OpenJPEG и JBIG2.',
        'Место чтения и закладки хранятся в памяти браузера на этом устройстве' + (store.memoryOnly ? ' — но сейчас браузер её не даёт, и они проживут только до закрытия страницы.' : '.'),
      ],
    });
    if (answer === 'extra') this.showDeviceCheck();
  },

  async showDeviceCheck() {
    this.loading('Проверяю устройство…');
    const lines = await deviceCheck();
    this.loading(null);
    const good = lines.every(line => line.ok);
    dialog({
      title: good ? 'Проверка устройства: всё работает' : 'Проверка устройства: есть замечания', okOnly: true, okText: 'Закрыть',
      text: lines.map(line => (line.ok ? '✓ ' : '✗ ') + line.name + ' — ' + line.detail),
    });
  },

  // ---------- закладки в файл и из файла ----------

  exportState() {
    const blob = new Blob([store.exportText()], { type: 'application/json' });
    const link = h('a', { href: URL.createObjectURL(blob), download: 'Читальня — закладки ' + new Date().toISOString().slice(0, 10) + '.json' });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 20000);
  },

  async importState(input) {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    try {
      const changed = store.importText(await file.text());
      if (this.state) { marksPanel.render(); }
      renderRecent();
      toast(changed ? 'Обновлено: ' + plural(changed, 'документ', 'документа', 'документов') : 'В файле нет ничего нового.');
    } catch (err) {
      toast('Файл не подошёл: ' + (err && err.message || 'ошибка'), 5000);
    }
  },
};

// ---------- всё связать ----------

function start() {
  // Значки на кнопках.
  const icons = { 'btn-side': 'menu', 'btn-prev': 'prev', 'btn-next': 'next', 'btn-zoom-out': 'minus', 'btn-zoom-in': 'plus',
    'btn-search': 'search', 'btn-mark': 'mark', 'btn-more': 'more', 'hit-prev': 'prev', 'hit-next': 'next', 'hit-close': 'close', 'btn-exit-reading': 'expand' };
  for (const [id, name] of Object.entries(icons)) $('#' + id).append(icon(name));

  const on = (id, handler, event = 'click') => $('#' + id).addEventListener(event, handler);

  // Верхняя панель.
  on('btn-side', () => app.setSide(appEl.classList.contains('side-closed')));
  on('btn-prev', () => viewer.goTo(viewer.current - (viewer.spread && viewer.current > 1 ? 2 : 1)));
  on('btn-next', () => viewer.goTo(viewer.current + (viewer.spread && viewer.current > 0 ? 2 : 1)));
  on('page-ind', () => app.askPage());
  on('btn-zoom-out', () => viewer.setZoom(viewer.zoom / 1.2));
  on('btn-zoom-in', () => viewer.setZoom(viewer.zoom * 1.2));
  on('btn-search', () => { app.setSide(true); panels.setTab('search'); $('#search-input').focus(); $('#search-input').select(); });
  on('btn-mark', () => marksPanel.toggle());
  on('btn-more', event => { event.stopPropagation(); app.updateMenu(); $('#menu').hidden = !$('#menu').hidden; });
  on('btn-exit-reading', () => app.toggleReading(false));
  on('shade', () => app.setSide(false));

  // Меню «Ещё».
  const closeMenu = () => { $('#menu').hidden = true; };
  document.addEventListener('click', event => { if (!event.target.closest('#menu')) closeMenu(); });
  for (const button of $$('#seg-color button')) button.addEventListener('click', () => app.setColor(button.dataset.color));
  on('m-fit-width', () => { viewer.setZoom(1); viewer.goTo(viewer.current); });
  on('m-fit-page', () => viewer.fitPage());
  on('m-zoom-out', () => viewer.setZoom(viewer.zoom / 1.2));
  on('m-zoom-in', () => viewer.setZoom(viewer.zoom * 1.2));
  on('m-spread', () => { viewer.setSpread(!viewer.spread); app.saveView(); app.updateMenu(); closeMenu(); });
  on('m-rotate', () => { viewer.rotate(); thumbs.reset(); if (panels.tab === 'thumbs') thumbs.activate(); app.saveView(); });
  on('m-reading', () => app.toggleReading(true));
  on('m-open-folder', () => { closeMenu(); app.pickFolder(); });
  on('m-open-files', () => { closeMenu(); $('#pick-files').click(); });
  on('m-export', () => { closeMenu(); app.exportState(); });
  on('m-import', () => { closeMenu(); $('#pick-state').click(); });
  on('m-about', () => { closeMenu(); app.about(); });

  // Выбор папки и файлов.
  for (const id of ['btn-open-folder', 'w-open-folder']) on(id, () => app.pickFolder());
  for (const id of ['btn-open-files', 'w-open-files']) on(id, () => $('#pick-files').click());
  on('pick-files', event => app.takeFiles(event.target), 'change');
  on('pick-folder', event => app.takeFiles(event.target), 'change');
  on('pick-state', event => app.importState(event.target), 'change');

  // Боковая панель.
  for (const button of $$('#tabs button')) button.addEventListener('click', () => panels.setTab(button.dataset.tab));
  on('catalog-filter', debounce(event => library.filter(event.target.value), 200), 'input');
  on('btn-add-mark', () => { if (!marksPanel.findHere()) marksPanel.toggle(); });
  on('search-form', event => { event.preventDefault(); searcher.run($('#search-input').value); $('#search-input').blur(); }, 'submit');
  on('hit-prev', () => searcher.go(searcher.now - 1));
  on('hit-next', () => searcher.go(searcher.now + 1));
  on('hit-close', () => searcher.clear());

  // Перемотка.
  on('scrub', event => viewer.goTo(Number(event.target.value) - 1), 'input');

  // Перетаскивание файлов и папок в окно.
  document.addEventListener('dragover', event => event.preventDefault());
  document.addEventListener('drop', async event => {
    event.preventDefault();
    app.loading('Разбираю перетащенное…');
    try { app.afterLibrary(await library.loadDrop(event.dataTransfer)); }
    catch (err) { console.warn(err); toast('Не удалось прочитать перетащенное.'); }
    finally { app.loading(null); }
  });

  // Клавиши (на компьютере).
  document.addEventListener('keydown', event => {
    const typing = /^(INPUT|TEXTAREA)$/.test(event.target.tagName) && event.target.type !== 'range';
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f' && app.doc) { event.preventDefault(); $('#btn-search').click(); return; }
    if (event.key === 'Escape') {
      if (!$('#menu').hidden) closeMenu();
      else if (appEl.classList.contains('reading')) app.toggleReading(false);
      else if (typing) event.target.blur();
      return;
    }
    if (typing || !app.doc || event.metaKey || event.ctrlKey || event.altKey) return;
    const step = viewer.spread ? 2 : 1;
    switch (event.key) {
      case 'ArrowRight': case 'PageDown': viewer.goTo(viewer.current + (viewer.spread && viewer.current === 0 ? 1 : step)); break;
      case 'ArrowLeft': case 'PageUp': viewer.goTo(viewer.current - (viewer.spread && viewer.current === 1 ? 1 : step)); break;
      case 'Home': viewer.goTo(0); break;
      case 'End': viewer.goTo(app.doc.pageCount - 1); break;
      case '+': case '=': viewer.setZoom(viewer.zoom * 1.2); break;
      case '-': viewer.setZoom(viewer.zoom / 1.2); break;
      case '0': viewer.setZoom(1); break;
      case 'b': case 'и': marksPanel.toggle(); break;
      case 'f': case 'а': app.toggleReading(); break;
      default: return;
    }
    event.preventDefault();
  });

  // Начальный вид.
  viewer.onPage = i => panels.onPage(i);
  viewer.initGestures();
  viewer.setColor(store.settings.color || 'normal');
  app.updateMenu();
  panels.tab = store.settings.tab || 'catalog';
  panels.setTab(panels.tab);
  app.setSide(!narrowScreen.matches && store.settings.side === true);
  renderRecent();
  library.render();
  $('#welcome-hint').textContent = store.memoryOnly
    ? 'Браузер сейчас не даёт постоянной памяти: место чтения и закладки проживут только до закрытия страницы.'
    : touchDevice
      ? 'Папку или файлы показывает системное окно выбора. На iPhone и iPad начните с папки одного журнала или одного года: так список появится быстрее.'
      : 'Папку или файлы показывает системное окно выбора: укажите диск и папку с журналами.';

  // Папка, которую браузер запомнил с прошлого раза (Chrome на компьютере).
  handleBox.get('библиотека').then(handle => {
    if (!handle || typeof handle.requestPermission !== 'function') return;
    for (const id of ['btn-reopen', 'w-reopen']) {
      const button = $('#' + id);
      button.textContent = 'Открыть «' + nfc(handle.name) + '» снова';
      button.hidden = false;
      button.onclick = async () => {
        const answer = await handle.requestPermission({ mode: 'read' });
        if (answer === 'granted') { $('#btn-reopen').hidden = $('#w-reopen').hidden = true; app.useHandle(handle); }
      };
    }
  });

  // Страница, открытая с сайта, запоминает себя для работы без интернета
  // (это нужно для значка на экране «Домой» iPhone и iPad).
  if (location.protocol === 'https:' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('Читальня: работа без сети не настроена', err));
  }
}

start();

/*
 * Средства самопроверки. Обычной работе не нужны; через них проверочные
 * сценарии открывают документы по адресу и читают состояние программы.
 */
window.chitalnyaTest = {
  app, viewer, library, store, searcher, thumbs, panels, marksPanel, outlinePanel,
  foldText, foldQuery, findInFolded,

  async openUrl(url, name) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return app.openBlob(await response.blob(), name || decodeURIComponent(url.split('/').pop()));
  },

  // Каталог из списка адресов: [{path, url, size}].
  libraryFromUrls(title, list) {
    return library.setEntries(title, list.map(item => ({
      path: item.path, size: item.size,
      getBlob: async () => (await fetch(item.url)).blob(),
    })));
  },

  // Дождаться, пока страница i будет нарисована.
  async waitRendered(i, timeout = 60000) {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      const done = viewer.rendered.get(i);
      if (done && !done.failed && !viewer.needs(i)) return true;
      if (done && done.failed) return false;
      await pause(50);
    }
    return false;
  },

  // Числа о нарисованной странице: размер холста и доля тёмных точек.
  pageStats(i) {
    const canvas = viewer.boxes[i] && viewer.boxes[i].querySelector('canvas');
    if (!canvas) return null;
    const probe = document.createElement('canvas');
    probe.width = 200;
    probe.height = Math.max(1, Math.round(200 * canvas.height / canvas.width));
    const ctx = probe.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 0, 0, probe.width, probe.height);
    const data = ctx.getImageData(0, 0, probe.width, probe.height).data;
    let dark = 0, sum = 0;
    for (let p = 0; p < data.length; p += 4) {
      const light = (data[p] + data[p + 1] + data[p + 2]) / 3;
      sum += light;
      if (light < 128) dark++;
    }
    const count = data.length / 4;
    return { width: canvas.width, height: canvas.height, dark: +(dark / count).toFixed(4), mean: +(sum / count).toFixed(1) };
  },

  info() {
    return {
      version: ENV.version,
      doc: app.doc ? { name: app.state.name, kind: app.doc.kind, pages: app.doc.pageCount } : null,
      page: viewer.current, zoom: +viewer.zoom.toFixed(4), spread: viewer.spread, rotation: viewer.rotation,
      color: pagesEl.dataset.color, tab: panels.tab,
      rendered: Array.from(viewer.rendered.entries()).filter(([, v]) => !v.failed).map(([i]) => i).sort((a, b) => a - b),
      failed: Array.from(viewer.rendered.entries()).filter(([, v]) => v.failed).map(([i]) => i),
      hits: searcher.hits.length, hitPages: Array.from(new Set(searcher.hits.map(hit => hit.page))),
      marks: app.state ? app.state.marks.map(m => ({ page: m.page, title: m.title })) : [],
      library: { title: library.title, docs: library.entries.length },
    };
  },
};

/*
 * Самопроверка по адресу — чтобы проверить программу в Safari, которым нельзя
 * управлять извне: страница сама выполняет проверки и отправляет итог.
 *   ?scenario=/проверка/сценарий.js            — полный сценарий проверок;
 *   ?selftest=<адрес документа>&find=<слово>&page=<N>&report=<куда отправить итог>
 *                                              — открыть один документ и найти слово.
 */
(async () => {
  const params = new URLSearchParams(location.search);
  // Проверочные адреса действуют только у разработчика, на этом же компьютере:
  // на сайте и в файле с диска страница не должна ничего загружать по чужой ссылке.
  if (!/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return;
  const scenario = params.get('scenario');
  if (scenario && scenario.startsWith('/') && !scenario.startsWith('//')) {
    document.head.append(h('script', { src: scenario }));
    return;
  }
  const target = params.get('selftest');
  if (!target) return;
  const result = { agent: navigator.userAgent, url: target };
  const started = performance.now();
  try {
    const test = window.chitalnyaTest;
    result.opened = await test.openUrl(target);
    result.openMs = Math.round(performance.now() - started);
    const page = Math.max(0, parseInt(params.get('page') || '1', 10) - 1);
    viewer.goTo(page);
    result.renderedPage = await test.waitRendered(viewer.current);
    result.renderMs = Math.round(performance.now() - started);
    result.stats = test.pageStats(viewer.current);
    if (params.get('find')) {
      await searcher.run(params.get('find'));
      result.findMs = Math.round(performance.now() - started);
    }
    const outline = await app.doc.outline();
    result.outline = outline.length;
    result.info = test.info();
  } catch (err) {
    result.error = String(err && err.stack || err);
  }
  document.documentElement.dataset.selftest = 'done';
  window.chitalnyaSelftest = result;
  if (params.get('report')) {
    try { await fetch(params.get('report'), { method: 'POST', body: JSON.stringify(result) }); } catch (err) { console.warn(err); }
  }
})();
