/*
 * Часть 7: боковая панель — оглавление, миниатюры, закладки, поиск.
 * (Каталог живёт в части 5.)
 */

// ---------- оглавление ----------

const outlinePanel = {
  loadedFor: null,

  reset() { this.loadedFor = null; $('#outline-tree').textContent = ''; },

  // Оглавление читается при первом открытии вкладки, а не вместе с документом.
  async load() {
    const doc = app.doc, el = $('#outline-tree');
    if (!doc) { el.textContent = ''; el.append(h('div', { class: 'note', text: 'Документ не открыт.' })); return; }
    if (this.loadedFor === doc) return;
    this.loadedFor = doc;
    el.textContent = '';
    el.className = 'tree';
    el.append(h('div', { class: 'note', text: 'Читаю оглавление…' }));
    let items = [];
    try { items = await doc.outline(); } catch (err) { console.warn('Читальня: оглавление не прочитано', err); }
    if (app.doc !== doc) return;
    el.textContent = '';
    if (!items.length) { el.append(h('div', { class: 'note', text: 'В этом документе нет оглавления.' })); return; }
    this.fill(el, items, doc);
  },

  fill(container, items, doc) {
    for (const item of items) {
      const go = async event => {
        if (event) event.preventDefault();       // название ведёт на страницу; раскрывает пункт только стрелка
        const page = await doc.resolve(item.target);
        if (app.doc !== doc) return;
        if (page == null) { toast('Этот пункт оглавления никуда не ведёт.'); return; }
        viewer.goTo(page);
        app.closeSideIfNarrow();
      };
      const title = item.title.trim() || '(без названия)';
      if (item.children.length) {
        const kids = h('div', { class: 'kids' });
        container.append(h('details', null, h('summary', null, h('span', { class: 'name', text: title, onclick: go })), kids));
        this.fill(kids, item.children, doc);
      } else {
        container.append(h('button', { class: 'leaf', onclick: go }, h('span', { class: 'name', text: title })));
      }
    }
  },
};

// ---------- миниатюры ----------

const thumbs = {
  doc: null,
  items: [],
  urls: new Map(),          // номер страницы → адрес готовой картинки
  wanted: new Set(),        // миниатюры, которые сейчас видны в списке и ещё не готовы
  observer: null,
  running: false,
  marked: -1,

  reset() {
    if (this.observer) this.observer.disconnect();
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
    this.wanted.clear();
    this.items = [];
    this.doc = null;
    this.marked = -1;
    $('#thumb-grid').textContent = '';
  },

  // Вызывается, когда открыли вкладку «Миниатюры».
  activate() {
    const doc = app.doc, grid = $('#thumb-grid');
    if (!doc) { grid.textContent = ''; grid.append(h('div', { class: 'note', text: 'Документ не открыт.' })); return; }
    if (this.doc !== doc) {
      this.reset();
      this.doc = doc;
      const panel = grid.parentElement;
      this.observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          const i = Number(entry.target.dataset.i);
          if (entry.isIntersecting && !this.urls.has(i)) this.wanted.add(i); else this.wanted.delete(i);
        }
        this.pump();
      }, { root: panel, rootMargin: '60% 0px 60% 0px' });
      const sideways = viewer.rotation % 180 !== 0;
      const fragment = document.createDocumentFragment();
      for (let i = 0; i < doc.pageCount; i++) {
        const size = viewer.sizes[i];
        const pic = h('div', { class: 'pic', style: 'aspect-ratio:' + (sideways ? size.h + '/' + size.w : size.w + '/' + size.h) });
        const item = h('button', { class: 'thumb', dataset: { i: String(i) }, onclick: () => { viewer.goTo(i); app.closeSideIfNarrow(); } },
          pic, h('span', { class: 'n', text: String(i + 1) }));
        item.pic = pic;
        this.items.push(item);
        fragment.append(item);
      }
      grid.append(fragment);
      for (const item of this.items) this.observer.observe(item);
    }
    this.mark(viewer.current, true);
    this.pump();
  },

  // Отметить текущую страницу в списке миниатюр.
  mark(i, scroll) {
    if (!this.items.length) return;
    if (this.items[this.marked]) this.items[this.marked].classList.remove('on');
    this.marked = i;
    const item = this.items[i];
    if (!item) return;
    item.classList.add('on');
    if (scroll) item.scrollIntoView({ block: 'center' });
  },

  /*
   * Миниатюры рисуются по одной и только когда основная лента страниц
   * не занята: читать важнее, чем разглядывать список.
   */
  async pump() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.wanted.size && this.doc && this.doc === app.doc && panels.tab === 'thumbs') {
        if (viewer.busy) { await pause(120); continue; }
        const i = Math.min(...this.wanted);
        this.wanted.delete(i);
        if (this.urls.has(i)) continue;
        const doc = this.doc, canvas = document.createElement('canvas');
        try {
          await doc.render(i, 220, viewer.rotation, canvas);
          const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8));
          if (this.doc !== doc || !blob) continue;
          const url = URL.createObjectURL(blob);
          this.urls.set(i, url);
          this.items[i].pic.append(h('img', { src: url, alt: '' }));
        } catch (err) {
          console.warn('Читальня: миниатюра ' + (i + 1) + ' не получилась', err);
        } finally {
          canvas.width = canvas.height = 0;
        }
      }
    } finally {
      this.running = false;
    }
  },
};

// ---------- закладки ----------

const marksPanel = {
  findHere() { return app.state ? app.state.marks.find(m => m.page === viewer.current) : null; },

  // Кнопка-флажок на верхней панели: поставить или снять закладку на текущей странице.
  toggle() {
    if (!app.state) return;
    const here = this.findHere();
    if (here) app.state.marks.splice(app.state.marks.indexOf(here), 1);
    else {
      app.state.marks.push({ page: viewer.current, title: '', at: Date.now() });
      app.state.marks.sort((a, b) => a.page - b.page);
      toast('Закладка на странице ' + (viewer.current + 1));
    }
    store.save();
    this.render();
  },

  async rename(mark) {
    const title = await dialog({ title: 'Название закладки', text: 'Страница ' + (mark.page + 1), input: mark.title || '' });
    if (title == null) return;
    mark.title = title.trim();
    store.save();
    this.render();
  },

  render() {
    $('#btn-mark').classList.toggle('on', !!this.findHere());
    const el = $('#mark-list');
    el.textContent = '';
    if (!app.state) { el.append(h('div', { class: 'note', text: 'Документ не открыт.' })); return; }
    if (!app.state.marks.length) {
      el.append(h('div', { class: 'note', text: 'Закладок пока нет. Флажок на верхней панели ставит закладку на открытой странице.' }));
      return;
    }
    for (const mark of app.state.marks) {
      const page = 'с. ' + (mark.page + 1);
      el.append(h('div', { class: 'row-item' + (mark.page === viewer.current ? ' on' : '') },
        h('button', { class: 'name', style: 'text-align:left', onclick: () => { viewer.goTo(mark.page); app.closeSideIfNarrow(); } },
          mark.title || 'Страница ' + (mark.page + 1), mark.title ? h('span', { class: 'small', text: page }) : null),
        h('div', { class: 'row-tools' },
          h('button', { title: 'Переименовать', 'aria-label': 'Переименовать', onclick: () => this.rename(mark) }, icon('edit')),
          h('button', { title: 'Удалить', 'aria-label': 'Удалить', onclick: () => {
            app.state.marks.splice(app.state.marks.indexOf(mark), 1);
            store.save();
            this.render();
          } }, icon('trash')))));
    }
  },
};

// ---------- поиск по документу ----------

const searcher = {
  query: '',
  hits: [],                 // найденные места: {page, rects, snippet}
  now: -1,                  // какое из них показано
  token: 0,                 // растёт при каждом новом поиске: старый поиск видит это и останавливается
  texts: new Map(),         // прочитанный текст страниц: номер → {text, folded}
  rows: [],
  ROW_LIMIT: 400,

  reset() {
    this.token++;
    this.query = '';
    this.hits = [];
    this.now = -1;
    this.texts.clear();
    this.rows = [];
    $('#search-list').textContent = '';
    $('#search-status').textContent = '';
    $('#hitbar').hidden = true;
  },

  // Убрать подсветку и результаты, но не забывать уже прочитанный текст.
  clear() {
    this.token++;
    this.query = '';
    this.hits = [];
    this.now = -1;
    this.rows = [];
    $('#search-list').textContent = '';
    $('#search-status').textContent = '';
    $('#hitbar').hidden = true;
    viewer.setMarks(new Map(), -1);
  },

  async run(raw) {
    const doc = app.doc;
    if (!doc) return;
    const query = foldQuery(raw);
    if (query === this.query && this.hits.length) { this.go(this.now + 1); return; }   // тот же запрос — к следующему месту
    this.clear();
    if (!query) return;
    const token = this.token;
    this.query = query;
    const status = $('#search-status');
    const marks = new Map();
    let pagesWithText = 0, pagesWithHits = 0;
    for (let i = 0; i < doc.pageCount; i++) {
      let page = this.texts.get(i);
      let spans = null;
      if (!page) {
        let read = { text: '', spans: [] };
        try { read = await doc.pageText(i); } catch (err) { console.warn('Читальня: текст страницы ' + (i + 1) + ' не прочитан', err); }
        if (token !== this.token || app.doc !== doc) return;
        // Запоминаем только сам текст: места слов нужны лишь на страницах с находками.
        page = { text: read.text, folded: foldText(read.text).text };
        spans = read.spans;
        this.texts.set(i, page);
      }
      if (page.text.trim()) pagesWithText++;
      if (page.folded.includes(query)) {
        if (!spans) {
          try { spans = (await doc.pageText(i)).spans; } catch { spans = []; }
          if (token !== this.token || app.doc !== doc) return;
        }
        const found = findInFolded(foldText(page.text), query);
        if (found.length) pagesWithHits++;
        const list = [];
        for (const [start, end] of found) {
          const hit = this.hits.length;
          const rects = rectsForRange(spans, start, end);
          this.hits.push({ page: i, rects, snippet: snippetAround(page.text, start, end) });
          for (const rect of rects) list.push({ ...rect, hit });
          this.addRow(hit);
        }
        marks.set(i, list);
      }
      if (i % 8 === 7 || i === doc.pageCount - 1) {
        status.textContent = 'Просмотрено страниц: ' + (i + 1) + ' из ' + doc.pageCount + '. Найдено: ' + this.hits.length;
        viewer.setMarks(marks, this.now);
        await pause(0);                       // дать браузеру отрисовать экран и принять касания
        if (token !== this.token || app.doc !== doc) return;
      }
    }
    if (this.hits.length) {
      status.textContent = 'Найдено: ' + this.hits.length + ' (' + plural(pagesWithHits, 'страница', 'страницы', 'страниц') + ')'
        + (this.hits.length > this.ROW_LIMIT ? '. В списке первые ' + this.ROW_LIMIT + '.' : '');
      // Начинаем с первого места на текущей странице или после неё.
      const from = this.hits.findIndex(hit => hit.page >= viewer.current);
      this.go(from < 0 ? 0 : from);
    } else {
      status.textContent = pagesWithText ? 'Ничего не найдено.' : 'В этом документе нет текстового слоя — искать не по чему.';
    }
  },

  addRow(hit) {
    if (hit >= this.ROW_LIMIT) return;
    const { page, snippet } = this.hits[hit];
    const row = h('button', { class: 'row-item', onclick: () => { this.go(hit); app.closeSideIfNarrow(); } },
      h('span', { class: 'name' }, snippet.before, h('mark', { text: snippet.match }), snippet.after),
      h('span', { class: 'meta', text: 'с. ' + (page + 1) }));
    this.rows[hit] = row;
    $('#search-list').append(row);
  },

  go(n) {
    const total = this.hits.length;
    if (!total) return;
    n = ((n % total) + total) % total;
    if (this.rows[this.now]) this.rows[this.now].classList.remove('on');
    this.now = n;
    const hit = this.hits[n];
    viewer.showHit(n, hit.page, hit.rects[0]);
    $('#hit-count').textContent = (n + 1) + ' из ' + total;
    $('#hitbar').hidden = false;
    const row = this.rows[n];
    if (row) { row.classList.add('on'); row.scrollIntoView({ block: 'nearest' }); }
  },
};

// ---------- вкладки ----------

const panels = {
  tab: 'catalog',

  setTab(name) {
    this.tab = name;
    for (const button of $$('#tabs button')) button.classList.toggle('on', button.dataset.tab === name);
    for (const panel of $$('.panel')) panel.hidden = panel.dataset.panel !== name;
    store.settings.tab = name;
    store.save();
    if (name === 'outline') outlinePanel.load();
    if (name === 'thumbs') thumbs.activate();
    if (name === 'marks') marksPanel.render();
  },

  // Открыли другой документ — всё, что относилось к прежнему, сбрасывается.
  onDocument() {
    outlinePanel.reset();
    thumbs.reset();
    searcher.reset();
    marksPanel.render();
    this.setTab(this.tab);
  },

  // Сменилась страница.
  onPage(i) {
    const total = app.doc ? app.doc.pageCount : 0;
    $('#page-ind').textContent = total ? (i + 1) + ' / ' + total : '—';
    const scrub = $('#scrub');
    if (document.activeElement !== scrub || !scrub.matches(':active')) scrub.value = String(i + 1);
    $('#btn-mark').classList.toggle('on', !!marksPanel.findHere());
    if (this.tab === 'thumbs') thumbs.mark(i, false);
    if (this.tab === 'marks') marksPanel.render();
    app.saveView();
  },
};
