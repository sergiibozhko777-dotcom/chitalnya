/*
 * Часть 5: каталог — дерево папок и документов.
 *
 * Страница не видит диск сама: человек показывает ей папку или файлы
 * через системное окно выбора. Откуда бы ни пришёл список, он приводится
 * к одному виду — массиву записей:
 *   { name, path, size, kind, key, getBlob() }
 * path — путь от выбранной папки; getBlob() отдаёт содержимое файла.
 */

const library = {
  title: '',
  entries: [],
  root: null,                 // дерево: {name, folders: Map, docs: [], count}
  byPath: new Map(),
  byKey: new Map(),
  leaves: new Map(),          // запись → её строка в дереве (чтобы отметить открытый документ)
  current: null,

  // ---------- загрузка списка ----------

  /*
   * Общий вход: принимает «сырые» записи {name, path, size, getBlob},
   * отбрасывает служебное и не-документы, строит дерево.
   */
  setEntries(title, raw) {
    const entries = [];
    for (const item of raw) {
      const path = nfc(item.path);
      const parts = path.split('/');
      const kind = docKind(parts[parts.length - 1]);
      if (!kind || parts.some(isHiddenName)) continue;
      const name = parts[parts.length - 1];
      entries.push({ name, path, size: item.size, kind, key: item.size != null ? docKey(name, item.size) : null, getBlob: item.getBlob });
    }
    entries.sort((a, b) => byName(a.path, b.path));
    this.title = title;
    this.entries = entries;
    this.byPath = new Map(entries.map(e => [e.path, e]));
    this.byKey = new Map(entries.filter(e => e.key).map(e => [e.key, e]));
    const root = { name: title, folders: new Map(), docs: [], count: 0 };
    for (const entry of entries) {
      const parts = entry.path.split('/');
      let node = root;
      node.count++;
      for (const part of parts.slice(0, -1)) {
        let next = node.folders.get(part);
        if (!next) node.folders.set(part, next = { name: part, folders: new Map(), docs: [], count: 0 });
        node = next;
        node.count++;
      }
      node.docs.push(entry);
    }
    this.root = root;
    this.render();
    return entries.length;
  },

  /*
   * Список из системного окна выбора (папка или несколько файлов).
   * Для папки у каждого файла есть путь «Папка/подпапка/файл».
   */
  async loadFiles(fileList) {
    const files = Array.from(fileList);
    if (!files.length) return 0;
    const paths = files.map(f => nfc(f.webkitRelativePath || f.name));
    const first = paths[0].split('/');
    const sameRoot = first.length > 1 && paths.every(p => p.startsWith(first[0] + '/'));
    const title = sameRoot ? first[0] : 'Выбранные файлы';
    const raw = [];
    let nativeState = null;
    files.forEach((file, i) => {
      const path = sameRoot ? paths[i].slice(first[0].length + 1) : paths[i];
      if (path === 'Читальня — данные/состояние.json') nativeState = file;
      raw.push({ path, size: file.size, getBlob: async () => file });
    });
    const count = this.setEntries(title, raw);
    if (nativeState) await this.takeNativeState(() => nativeState.text());
    return count;
  },

  /*
   * Папка через «ручку» (Chrome на компьютере). Обходится вся, зато
   * браузер помнит папку между запусками. Размер файла здесь не узнать,
   * не открыв его, поэтому ключ документа вычисляется при открытии.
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
    const count = this.setEntries(nfc(dirHandle.name), raw);
    if (stateHandle) {
      await this.takeNativeState(async () => (await (await stateHandle.getFileHandle('состояние.json')).getFile()).text());
    }
    return count;
  },

  // Перетаскивание файлов и папок в окно (на компьютере).
  async loadDrop(dataTransfer) {
    const roots = Array.from(dataTransfer.items || [])
      .map(item => item.webkitGetAsEntry ? item.webkitGetAsEntry() : null).filter(Boolean);
    if (!roots.length) return this.loadFiles(dataTransfer.files);
    const raw = [];
    const single = roots.length === 1 && roots[0].isDirectory;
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
        for (const kid of batch) await walk(kid, prefix + (single && entry === roots[0] ? '' : name + '/'));
      }
    };
    for (const entry of roots) await walk(entry, '');
    return this.setEntries(single ? nfc(roots[0].name) : 'Перетащенные файлы', raw);
  },

  // Место чтения и закладки из программы для Mac, если её данные лежат в выбранной папке.
  async takeNativeState(readText) {
    try {
      const changed = store.importNative(await readText(), path => {
        const entry = this.byPath.get(path);
        return entry ? entry.key || ('путь|' + entry.path) : null;
      });
      if (changed) toast('Подхвачены места чтения и закладки из программы для Mac: ' + plural(changed, 'документ', 'документа', 'документов'));
    } catch (err) { console.warn('Читальня: данные программы для Mac не прочитаны', err); }
  },

  // ---------- поиск записи ----------

  // Запись для строки из «Недавних»: сначала по имени и размеру, потом по пути.
  find(recent) {
    return this.byKey.get(recent.key) || (recent.path && this.byPath.get(recent.path)) || null;
  },

  // ---------- отрисовка ----------

  render() {
    const tree = $('#catalog-tree');
    tree.textContent = '';
    tree.className = 'tree';
    this.leaves.clear();
    $('#catalog-filter').hidden = !this.root || this.entries.length < 8;
    $('#catalog-filter').value = '';
    if (!this.root) { $('#catalog-head').textContent = ''; return; }
    $('#catalog-head').textContent = this.title + ' — ' + plural(this.entries.length, 'документ', 'документа', 'документов');
    if (!this.entries.length) {
      tree.append(h('div', { class: 'note', text: 'В выбранном нет ни PDF, ни DjVu.' }));
      return;
    }
    this.fillFolder(tree, this.root);
    // Единственную папку верхнего уровня раскрываем сразу — незачем заставлять нажимать.
    const top = $$(':scope > details', tree);
    if (top.length === 1 && !this.root.docs.length) top[0].open = true;
  },

  // Содержимое папки строится, только когда её раскрывают: в архиве тысячи файлов.
  fillFolder(container, node) {
    const folders = Array.from(node.folders.values()).sort((a, b) => byName(a.name, b.name));
    for (const folder of folders) {
      const kids = h('div', { class: 'kids' });
      const details = h('details', null,
        h('summary', null, h('span', { class: 'name', text: folder.name }), h('span', { class: 'count', text: String(folder.count) })),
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
    const folder = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
    const button = h('button', { class: 'leaf' + (entry === this.current ? ' on' : ''), onclick: () => app.openEntry(entry) },
      h('span', { class: 'name' }, title, withPath && folder ? h('span', { class: 'small', text: folder }) : null),
      h('span', { class: 'kind', text: entry.kind }),
      entry.size != null ? h('span', { class: 'count', text: formatSize(entry.size) }) : null);
    if (!withPath) this.leaves.set(entry, button);
    return button;
  },

  // Фильтр: вместо дерева — плоский список совпадений по имени и пути.
  filter(text) {
    const tree = $('#catalog-tree');
    const query = foldQuery(text);
    if (!query) { this.render(); $('#catalog-filter').value = ''; return; }
    tree.textContent = '';
    this.leaves.clear();
    const words = query.split(' ');
    const matches = this.entries.filter(entry => {
      const hay = foldQuery(entry.path);
      return words.every(word => hay.includes(word));
    });
    const LIMIT = 300;
    for (const entry of matches.slice(0, LIMIT)) tree.append(this.leaf(entry, true));
    tree.append(h('div', { class: 'note', text: matches.length ? (matches.length > LIMIT ? 'Показаны первые ' + LIMIT + ' из ' + matches.length + '. Уточните запрос.' : 'Найдено: ' + matches.length) : 'Ничего не найдено.' }));
  },

  setCurrent(entry) {
    const old = this.leaves.get(this.current);
    if (old) old.classList.remove('on');
    this.current = entry;
    const now = this.leaves.get(entry);
    if (now) now.classList.add('on');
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
