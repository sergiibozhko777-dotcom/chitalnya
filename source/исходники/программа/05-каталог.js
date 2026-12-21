/*
 * Часть 5: каталог — папки библиотеки и документы в них.
 *
 * Страница не видит ни диск, ни iCloud сама: человек показывает ей папку
 * через системное окно выбора. Библиотека обычно лежит в нескольких папках
 * (журналы, книги, энциклопедии…), поэтому каталог держит несколько «корней» —
 * по одному на каждую показанную папку.
 *
 * Список документов каждой папки запоминается в браузере. При следующем
 * запуске каталог виден сразу, но папки «не подключены»: читать файлы можно
 * только после того, как человек покажет папку снова. Коснулся документа —
 * программа просит указать папку и сама открывает то, что просили.
 *
 * Запись о документе: { name, path, rel, root, size, kind, key, getBlob }
 *   path — «Папка/подпапка/файл», rel — путь внутри своей папки;
 *   getBlob() отдаёт содержимое; у неподключённой папки его нет (null).
 */

const LOOSE = 'Выбранные файлы';       // условная «папка» для файлов, выбранных поштучно

const library = {
  roots: new Map(),           // название папки → { title, entries, live, at }
  handles: {},                // название папки → «ручка» (только Chrome на компьютере)
  entries: [],                // все документы всех папок
  tree: null,                 // дерево: { name, folders: Map, docs: [], count, root? }
  byPath: new Map(),
  byKey: new Map(),
  leaves: new Map(),          // запись → её строка в дереве (чтобы отметить открытый документ)
  current: null,

  // ---------- папки ----------

  /*
   * Добавляет папку в каталог или заменяет одноимённую. raw — «сырые» записи
   * {path, size, getBlob}, пути считаются от самой папки. Служебное и то, что
   * не PDF и не DjVu, отбрасывается. Возвращает число документов в папке.
   */
  addRoot(title, raw, live = true) {
    title = nfc(title);
    const entries = [];
    for (const item of raw) {
      const rel = nfc(item.path);
      const parts = rel.split('/');
      const name = parts[parts.length - 1];
      const kind = docKind(name);
      if (!kind || parts.some(isHiddenName)) continue;
      entries.push({
        name, rel, root: title, path: title + '/' + rel, size: item.size, kind,
        key: item.size != null ? docKey(name, item.size) : null,
        getBlob: live ? item.getBlob : null,
      });
    }
    entries.sort((a, b) => byName(a.rel, b.rel));
    this.roots.set(title, { title, entries, live, at: Date.now() });
    this.rebuild();
    return entries.length;
  },

  // Собирает общий список и дерево из всех папок.
  rebuild() {
    const titles = Array.from(this.roots.keys()).sort(byName);
    this.entries = titles.flatMap(title => this.roots.get(title).entries);
    this.byPath = new Map(this.entries.map(e => [e.path, e]));
    // Одинаковый документ может лежать в двух папках — предпочитаем подключённую.
    this.byKey = new Map();
    for (const entry of this.entries) {
      if (!entry.key) continue;
      const known = this.byKey.get(entry.key);
      if (!known || (!known.getBlob && entry.getBlob)) this.byKey.set(entry.key, entry);
    }
    const tree = { name: '', folders: new Map(), docs: [], count: 0 };
    for (const title of titles) {
      const top = { name: title, folders: new Map(), docs: [], count: 0, root: this.roots.get(title) };
      tree.folders.set(title, top);
      for (const entry of top.root.entries) {
        let node = top;
        node.count++;
        tree.count++;
        for (const part of entry.rel.split('/').slice(0, -1)) {
          let next = node.folders.get(part);
          if (!next) node.folders.set(part, next = { name: part, folders: new Map(), docs: [], count: 0 });
          node = next;
          node.count++;
        }
        node.docs.push(entry);
      }
    }
    this.tree = tree;
    this.render();
  },

  // Запомнить списки папок в браузере (содержимое файлов не запоминается — только имена и размеры).
  remember() {
    const saved = [];
    for (const root of this.roots.values()) {
      if (root.title === LOOSE) continue;
      saved.push({ title: root.title, at: root.at, items: root.entries.map(e => [e.rel, e.size]) });
    }
    return handleBox.set('каталог', saved);
  },

  // При запуске: показать запомненные папки (пока не подключёнными).
  async restore() {
    const saved = await handleBox.get('каталог');
    this.handles = (await handleBox.get('ручки-папок')) || {};
    if (!Array.isArray(saved)) return;
    for (const root of saved) {
      if (!root || !root.title || !Array.isArray(root.items)) continue;
      this.addRoot(root.title, root.items.map(([path, size]) => ({ path, size })), false);
      this.roots.get(nfc(root.title)).at = root.at || 0;
    }
  },

  forgetAll() {
    this.roots.clear();
    this.handles = {};
    this.rebuild();
    handleBox.set('ручки-папок', {});
    return this.remember();
  },

  // ---------- откуда берётся список ----------

  /*
   * Список из системного окна выбора (папка или несколько файлов).
   * Для папки у каждого файла есть путь «Папка/подпапка/файл».
   */
  async loadFiles(fileList) {
    const files = Array.from(fileList);
    if (!files.length) return { title: null, count: 0 };
    const paths = files.map(f => nfc(f.webkitRelativePath || f.name));
    const first = paths[0].split('/');
    const isFolder = first.length > 1 && paths.every(p => p.startsWith(first[0] + '/'));
    const title = isFolder ? first[0] : LOOSE;
    const raw = [];
    let nativeState = null;
    files.forEach((file, i) => {
      const path = isFolder ? paths[i].slice(first[0].length + 1) : paths[i];
      if (path === 'Читальня — данные/состояние.json') nativeState = file;
      raw.push({ path, size: file.size, getBlob: async () => file });
    });
    const count = this.addRoot(title, raw);
    if (nativeState) await this.takeNativeState(title, () => nativeState.text());
    await this.remember();
    return { title, count };
  },

  /*
   * Папка через «ручку» (Chrome на компьютере). Браузер помнит такую папку
   * между запусками, и её можно подключить без окна выбора. Размер файла здесь
   * не узнать, не открыв его, поэтому ключ документа вычисляется при открытии.
   */
  async loadHandle(dirHandle, onProgress) {
    const raw = [];
    let stateHandle = null;
    const walk = async (dir, prefix) => {
      for await (const [name, handle] of dir.entries()) {
        const clean = nfc(name);
        if (handle.kind === 'directory') {
          if (prefix === '' && clean === 'Читальня — данные') stateHandle = handle;
          if (isHiddenName(clean)) continue;
          await walk(handle, prefix + clean + '/');
        } else if (docKind(clean) && !isHiddenName(clean)) {
          raw.push({ path: prefix + clean, size: null, getBlob: () => handle.getFile() });
          if (onProgress && raw.length % 200 === 0) onProgress(raw.length);
        }
      }
    };
    await walk(dirHandle, '');
    const title = nfc(dirHandle.name);
    const count = this.addRoot(title, raw);
    this.handles[title] = dirHandle;
    handleBox.set('ручки-папок', this.handles);
    if (stateHandle) {
      await this.takeNativeState(title, async () => (await (await stateHandle.getFileHandle('состояние.json')).getFile()).text());
    }
    await this.remember();
    return { title, count };
  },

  // Перетаскивание файлов и папок в окно (на компьютере).
  async loadDrop(dataTransfer) {
    const tops = Array.from(dataTransfer.items || [])
      .map(item => item.webkitGetAsEntry ? item.webkitGetAsEntry() : null).filter(Boolean);
    if (!tops.length) return this.loadFiles(dataTransfer.files);
    const single = tops.length === 1 && tops[0].isDirectory;
    const raw = [];
    const walk = async (entry, prefix) => {
      const name = nfc(entry.name);
      if (entry.isFile) {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        raw.push({ path: prefix + name, size: file.size, getBlob: async () => file });
        return;
      }
      if (isHiddenName(name)) return;
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const kid of batch) await walk(kid, prefix + (single && entry === tops[0] ? '' : name + '/'));
      }
    };
    for (const entry of tops) await walk(entry, '');
    const title = single ? nfc(tops[0].name) : LOOSE;
    const count = this.addRoot(title, raw);
    await this.remember();
    return { title, count };
  },

  // Место чтения и закладки из программы для Mac, если её данные лежат в показанной папке.
  async takeNativeState(title, readText) {
    try {
      const changed = store.importNative(await readText(), rel => {
        const entry = this.byPath.get(title + '/' + rel);
        return entry ? entry.key || ('путь|' + entry.path) : null;
      });
      if (changed) toast('Подхвачены места чтения и закладки из программы для Mac: ' + plural(changed, 'документ', 'документа', 'документов'));
    } catch (err) { console.warn('Читальня: данные программы для Mac не прочитаны', err); }
  },

  // ---------- поиск записи ----------

  // Запись по строке из «Недавних» или по отложенной просьбе: по имени и размеру, потом по пути.
  find(wanted) {
    return (wanted.key && this.byKey.get(wanted.key)) || (wanted.path && this.byPath.get(wanted.path)) || null;
  },

  // ---------- отрисовка ----------

  render() {
    const box = $('#catalog-tree');
    box.textContent = '';
    box.className = 'tree';
    this.leaves.clear();
    const total = this.entries.length, folders = this.roots.size;
    $('#catalog-filter').hidden = total < 8;
    $('#catalog-filter').value = '';
    const head = $('#catalog-head');
    if (!folders) { head.textContent = ''; this.renderWelcome(); return; }
    const offline = Array.from(this.roots.values()).filter(root => !root.live).length;
    head.textContent = plural(folders, 'папка', 'папки', 'папок') + ', ' + plural(total, 'документ', 'документа', 'документов')
      + (offline ? '. Не подключено: ' + offline + ' — коснитесь документа, и программа попросит показать папку.' : '');
    this.fillFolder(box, this.tree);
    // Единственную папку раскрываем сразу — незачем заставлять нажимать.
    const top = $$(':scope > details', box);
    if (top.length === 1) top[0].open = true;
    this.renderWelcome();
  },

  // Содержимое папки строится, только когда её раскрывают: в архиве тысячи файлов.
  fillFolder(container, node) {
    const folders = Array.from(node.folders.values()).sort((a, b) => byName(a.name, b.name));
    for (const folder of folders) {
      const kids = h('div', { class: 'kids' });
      const details = h('details', null,
        h('summary', null,
          h('span', { class: 'name', text: folder.name }),
          folder.root && !folder.root.live ? h('span', { class: 'kind off', text: 'не подключена' }) : null,
          h('span', { class: 'count', text: String(folder.count) })),
        kids);
      details.addEventListener('toggle', () => {
        if (details.open && !kids.childElementCount) this.fillFolder(kids, folder);
      });
      container.append(details);
    }
    for (const entry of node.docs) container.append(this.leaf(entry, false));
  },

  leaf(entry, withPath) {
    const title = entry.name.replace(/\.(pdf|djvu?)$/i, '');
    const folder = entry.path.slice(0, entry.path.lastIndexOf('/'));
    const button = h('button', { class: 'leaf' + (entry === this.current ? ' on' : ''), onclick: () => app.openEntry(entry) },
      h('span', { class: 'name' }, title, withPath ? h('span', { class: 'small', text: folder }) : null),
      h('span', { class: 'kind', text: entry.kind }),
      entry.size != null ? h('span', { class: 'count', text: formatSize(entry.size) }) : null);
    if (!withPath) this.leaves.set(entry, button);
    return button;
  },

  // Фильтр: вместо дерева — плоский список совпадений по имени и пути.
  filter(text) {
    const box = $('#catalog-tree');
    const query = foldQuery(text);
    if (!query) { this.render(); return; }
    box.textContent = '';
    this.leaves.clear();
    const words = query.split(' ');
    const matches = this.entries.filter(entry => {
      const hay = foldQuery(entry.path);
      return words.every(word => hay.includes(word));
    });
    const LIMIT = 300;
    for (const entry of matches.slice(0, LIMIT)) box.append(this.leaf(entry, true));
    box.append(h('div', { class: 'note', text: matches.length ? (matches.length > LIMIT ? 'Показаны первые ' + LIMIT + ' из ' + matches.length + '. Уточните запрос.' : 'Найдено: ' + matches.length) : 'Ничего не найдено.' }));
  },

  setCurrent(entry) {
    const old = this.leaves.get(this.current);
    if (old) old.classList.remove('on');
    this.current = entry;
    const now = this.leaves.get(entry);
    if (now) now.classList.add('on');
  },

  // Кнопка «Каталог» на экране приветствия — когда есть запомненные папки.
  renderWelcome() {
    const button = $('#w-catalog');
    button.hidden = !this.entries.length;
    if (this.entries.length) {
      button.textContent = 'Каталог: ' + plural(this.entries.length, 'документ', 'документа', 'документов')
        + ' в ' + plural(this.roots.size, 'папке', 'папках', 'папках');
    }
  },
};

// ---------- «Недавние» ----------
// Показываются и на экране приветствия, и под каталогом.
function renderRecent() {
  const items = store.recent(8);
  for (const [box, list] of [['#recent-box', '#recent-list'], ['#w-recent', '#w-recent-list']]) {
    $(box).hidden = !items.length;
    const el = $(list);
    el.textContent = '';
    for (const item of items) {
      el.append(h('button', { class: 'row-item', onclick: () => app.openRecent(item) },
        h('span', { class: 'name' }, item.name.replace(/\.(pdf|djvu?)$/i, '')),
        h('span', { class: 'meta', text: 'с. ' + ((item.page || 0) + 1) })));
    }
  }
}
