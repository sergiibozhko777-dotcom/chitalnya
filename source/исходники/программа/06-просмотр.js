/*
 * Часть 6: просмотр — лента страниц, масштаб, разворот, поворот, подсветка.
 *
 * Как устроена лента. Для каждой страницы сразу создаётся пустая рамка
 * нужных пропорций, поэтому полоса прокрутки с самого начала правильной
 * длины. Сами страницы рисуются только рядом с видимым местом и по одной:
 * страница скана — это десятки мегабайт, а память телефона не резиновая.
 * Ушедшие далеко страницы стираются.
 *
 * Масштаб считается от ширины окна: 1 — страница во всю ширину.
 */

const view = $('#view');
const pagesEl = $('#pages');
const narrowScreen = window.matchMedia('(max-width: 820px)');
// Телефон или планшет: у них браузер даёт под холсты намного меньше памяти, чем на компьютере.
const touchDevice = navigator.maxTouchPoints > 1;

// Поворот прямоугольника подсветки вместе со страницей (координаты в долях страницы).
function rotateRect(r, rotation) {
  switch (rotation) {
    case 90: return { x: 1 - r.y - r.h, y: r.x, w: r.h, h: r.w };
    case 180: return { x: 1 - r.x - r.w, y: 1 - r.y - r.h, w: r.w, h: r.h };
    case 270: return { x: r.y, y: 1 - r.x - r.w, w: r.h, h: r.w };
    default: return r;
  }
}

const viewer = {
  doc: null,
  sizes: [],             // размеры страниц при 100 %: {w, h}
  boxes: [],             // рамки страниц
  zoom: 1,
  spread: false,
  rotation: 0,
  current: 0,
  pw: 600,               // текущая ширина страницы на экране
  near: new Set(),       // страницы рядом с видимым местом
  rendered: new Map(),   // нарисованные: номер → {width, rotation, area} или {failed}
  busy: false,           // сейчас что-то рисуется
  settled: true,         // масштаб «успокоился» (во время щипка заново не рисуем)
  tops: null,            // запомненные вертикальные положения рамок
  marks: new Map(),      // подсветка: номер страницы → [{x, y, w, h, hit}]
  painted: new Set(),
  nowHit: -1,
  observer: null,
  lastWidth: 0,
  onPage() {},           // сообщает остальной программе о смене страницы

  // ---------- открытие и закрытие ----------

  async show(doc, state) {
    this.clear();
    this.doc = doc;
    this.sizes = new Array(doc.pageCount).fill(doc.firstSize);
    if (doc.kind === 'djvu') {
      // У DjVu размеры всех страниц известны сразу.
      for (let i = 0; i < doc.pageCount; i++) this.sizes[i] = await doc.pageSize(i);
    }
    this.spread = !!state.spread;
    this.rotation = state.rotation || 0;
    this.zoom = state.zoom > 0 ? state.zoom : this.defaultZoom();
    this.build();
    this.goTo(state.page || 0);
    if (doc.kind === 'pdf') setTimeout(() => this.learnSizes(doc), 1200);
  },

  clear() {
    if (this.observer) this.observer.disconnect();
    for (const box of this.boxes) {
      const canvas = box.querySelector('canvas');
      if (canvas) canvas.width = canvas.height = 0;
    }
    pagesEl.textContent = '';
    this.doc = null;
    this.boxes = [];
    this.near.clear();
    this.rendered.clear();
    this.marks = new Map();
    this.painted.clear();
    this.nowHit = -1;
    this.tops = null;
    this.busy = false;
    this.current = 0;
  },

  // На широком экране страница во всю ширину слишком крупна — начинаем с удобной.
  defaultZoom() { return Math.min(1, 980 / this.fitWidth()); },

  // Ширина страницы, при которой она (или разворот) точно вписывается в окно.
  fitWidth() {
    const pad = narrowScreen.matches ? 4 : 10, gap = narrowScreen.matches ? 4 : 8;
    const columns = this.spread ? 2 : 1;
    return Math.max(80, (view.clientWidth - pad * 2 - gap * (columns - 1)) / columns);
  },

  applyWidth() {
    this.pw = this.fitWidth() * this.zoom;
    pagesEl.style.setProperty('--pw', this.pw.toFixed(2));
    this.lastWidth = view.clientWidth;
  },

  applySize(i) {
    const size = this.sizes[i], sideways = this.rotation % 180 !== 0;
    this.boxes[i].style.aspectRatio = sideways ? size.h + ' / ' + size.w : size.w + ' / ' + size.h;
  },

  // Строит рамки всех страниц. В развороте первая страница (обложка) стоит одна.
  build() {
    if (this.observer) this.observer.disconnect();
    this.observer = new IntersectionObserver(entries => this.onNear(entries), { root: view, rootMargin: '120% 0px 120% 0px' });
    pagesEl.textContent = '';
    this.boxes = [];
    this.near.clear();
    this.rendered.clear();
    this.painted.clear();
    const fragment = document.createDocumentFragment();
    const total = this.doc.pageCount;
    let i = 0;
    while (i < total) {
      const row = h('div', { class: 'row' });
      const inRow = this.spread && i > 0 ? 2 : 1;
      for (let k = 0; k < inRow && i < total; k++, i++) {
        const box = h('div', { class: 'page', dataset: { i: String(i) } },
          h('div', { class: 'marks' }), h('div', { class: 'num', text: String(i + 1) }));
        this.boxes.push(box);
        this.applySize(i);
        row.append(box);
      }
      fragment.append(row);
    }
    pagesEl.append(fragment);
    this.applyWidth();
    this.tops = null;
    for (const box of this.boxes) this.observer.observe(box);
  },

  /*
   * У PDF заранее известен размер только первой страницы; остальные узнаём
   * в фоне и поправляем рамки, удерживая видимое место на экране.
   */
  async learnSizes(doc) {
    let batch = [];
    const apply = () => {
      if (!batch.length || this.doc !== doc) return;
      const anchor = this.capture();
      for (const [i, size] of batch) { this.sizes[i] = size; this.applySize(i); }
      batch = [];
      this.tops = null;
      this.restore(anchor);
    };
    for (let i = 1; i < doc.pageCount; i++) {
      if (this.doc !== doc) return;
      let size;
      try { size = await doc.pageSize(i); } catch { continue; }
      const old = this.sizes[i];
      if (Math.abs(size.w / size.h - old.w / old.h) > 0.004) batch.push([i, size]);
      else this.sizes[i] = size;
      if (i % 25 === 0) { apply(); await pause(0); }
    }
    apply();
  },

  // ---------- что рисовать и когда ----------

  onNear(entries) {
    for (const entry of entries) {
      const i = Number(entry.target.dataset.i);
      if (entry.isIntersecting) { this.near.add(i); this.paintMarks(i); }
      else this.near.delete(i);
    }
    this.schedule();
  },

  // Нужная ширина холста в точках экрана: по размеру на экране и чёткости
  // дисплея, но не больше, чем выдержит холст.
  wantWidth(i) {
    const size = this.sizes[i], sideways = this.rotation % 180 !== 0;
    const tall = sideways ? size.w / size.h : size.h / size.w;
    const sharp = Math.min(window.devicePixelRatio || 1, 3);
    const limit = Math.sqrt(MAX_CANVAS_AREA / tall);
    return Math.max(64, Math.round(Math.min(this.pw * sharp, limit)));
  },

  needs(i) {
    const done = this.rendered.get(i);
    if (!done) return true;
    if (done.failed) return false;
    if (done.rotation !== this.rotation) return true;
    const want = this.wantWidth(i);
    return Math.abs(done.width - want) / want > 0.12;
  },

  schedule() {
    if (this.busy || !this.doc || !this.settled) return;
    // Кандидаты — страницы рядом с видимым местом (их сообщает браузер) и, на всякий
    // случай, текущая с двумя соседними: браузер может сообщить о видимости с опозданием,
    // а страница под глазами должна появиться в любом случае.
    const candidates = new Set(this.near);
    for (const i of [this.current - 1, this.current, this.current + 1]) {
      if (i >= 0 && i < this.boxes.length) candidates.add(i);
    }
    let best = null, bestDistance = Infinity;
    for (const i of candidates) {
      if (!this.needs(i)) continue;
      const distance = Math.abs(i - this.current);
      if (distance < bestDistance) { best = i; bestDistance = distance; }
    }
    if (best == null) return;
    this.busy = true;
    this.renderPage(best).finally(() => { this.busy = false; this.schedule(); });
  },

  async renderPage(i) {
    const doc = this.doc, rotation = this.rotation, width = this.wantWidth(i);
    const canvas = document.createElement('canvas');
    try {
      await doc.render(i, width, rotation, canvas);
    } catch (err) {
      canvas.width = canvas.height = 0;
      if (this.doc !== doc || (err && err.name === 'RenderingCancelledException')) return;
      console.warn('Читальня: страница ' + (i + 1) + ' не нарисована', err);
      this.rendered.set(i, { failed: true });
      this.boxes[i].classList.add('failed');
      return;
    }
    if (this.doc !== doc) { canvas.width = canvas.height = 0; return; }
    const box = this.boxes[i];
    const old = box.querySelector('canvas');
    if (old) { old.width = old.height = 0; old.remove(); }
    const area = canvas.width * canvas.height;
    box.prepend(canvas);
    box.classList.add('ready');
    box.classList.remove('failed');
    this.rendered.set(i, { width, rotation, area });
    this.evict();
  },

  drop(i) {
    const box = this.boxes[i];
    const canvas = box.querySelector('canvas');
    if (canvas) { canvas.width = canvas.height = 0; canvas.remove(); }
    box.classList.remove('ready');
    this.rendered.delete(i);
  },

  // Держим в памяти ограниченное число точек; сначала стираем самые далёкие страницы.
  evict() {
    const budget = narrowScreen.matches || touchDevice ? 50e6 : 130e6;
    let total = 0;
    for (const done of this.rendered.values()) total += done.area || 0;
    if (total <= budget) return;
    const order = Array.from(this.rendered.keys())
      .filter(i => Math.abs(i - this.current) > 1)
      .sort((a, b) => (this.near.has(a) - this.near.has(b)) || Math.abs(b - this.current) - Math.abs(a - this.current));
    for (const i of order) {
      if (total <= budget) break;
      total -= this.rendered.get(i).area || 0;
      this.drop(i);
    }
  },

  // ---------- положение ----------

  getTops() {
    if (!this.tops) this.tops = this.boxes.map(box => box.parentElement.offsetTop);
    return this.tops;
  },

  // Страница, которая сейчас «под глазами» (чуть выше середины окна).
  pageAtEye() {
    const tops = this.getTops();
    const y = view.scrollTop + view.clientHeight * 0.4;
    let low = 0, high = tops.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (tops[middle] <= y) low = middle; else high = middle - 1;
    }
    while (low > 0 && tops[low - 1] === tops[low]) low--;      // в развороте — левая страница пары
    return low;
  },

  goTo(i) {
    if (!this.doc) return;
    i = clamp(Math.round(i) || 0, 0, this.doc.pageCount - 1);
    view.scrollTop = this.getTops()[i] - (narrowScreen.matches ? 4 : 8);
    this.setCurrent(i);
    this.schedule();
  },

  setCurrent(i) {
    if (i === this.current && this.announced === this.doc) return;
    this.current = i;
    this.announced = this.doc;
    this.onPage(i);
  },

  /*
   * «Якорь»: запоминаем, какая точка какой страницы находится в данном месте
   * окна, меняем раскладку и возвращаем эту точку на место. Так при щипке
   * страница растёт из-под пальцев, а не убегает.
   */
  capture(ax, ay) {
    const frame = view.getBoundingClientRect();
    if (ax == null) { ax = view.clientWidth / 2; ay = Math.min(view.clientHeight * 0.3, 220); }
    let box = document.elementFromPoint(frame.left + ax, frame.top + ay);
    box = box && box.closest ? box.closest('.page') : null;
    if (!box || !pagesEl.contains(box)) box = this.boxes[this.current];
    const r = box.getBoundingClientRect();
    return { box, ax, ay, fx: (frame.left + ax - r.left) / r.width, fy: (frame.top + ay - r.top) / r.height };
  },

  restore(anchor) {
    if (!anchor.box.isConnected) return;
    const frame = view.getBoundingClientRect();
    const r = anchor.box.getBoundingClientRect();
    view.scrollLeft += r.left + anchor.fx * r.width - (frame.left + anchor.ax);
    view.scrollTop += r.top + anchor.fy * r.height - (frame.top + anchor.ay);
  },

  // ---------- масштаб, разворот, поворот, цвет ----------

  setZoom(zoom, ax, ay) {
    zoom = clamp(zoom, 0.2, 8);
    if (!this.doc || !Number.isFinite(zoom) || Math.abs(zoom - this.zoom) < 1e-4) return;
    const anchor = this.capture(Number.isFinite(ax) ? ax : undefined, ay);
    this.zoom = zoom;
    this.applyWidth();
    this.tops = null;
    this.restore(anchor);
    // Пока масштаб меняется, нарисованное просто растягивается; заново
    // рисуем один раз, когда движение закончилось.
    this.settled = false;
    this.settle();
  },

  fitPage() {
    if (!this.doc) return;
    const size = this.sizes[this.current], sideways = this.rotation % 180 !== 0;
    const wide = sideways ? size.h / size.w : size.w / size.h;
    const height = view.clientHeight - (narrowScreen.matches ? 12 : 24);
    this.setZoom(Math.min(1, height * wide / this.fitWidth()));
    this.goTo(this.current);
  },

  setSpread(on) {
    if (!this.doc || on === this.spread) return;
    const page = this.current;
    this.spread = on;
    this.build();
    this.goTo(page);
  },

  rotate() {
    if (!this.doc) return;
    const page = this.current;
    this.rotation = (this.rotation + 90) % 360;
    for (const i of Array.from(this.rendered.keys())) this.drop(i);
    for (let i = 0; i < this.boxes.length; i++) this.applySize(i);
    this.tops = null;
    this.goTo(page);
    for (const i of this.near) this.paintMarks(i);
  },

  setColor(mode) {
    pagesEl.dataset.color = mode;
    $('#app').dataset.color = mode;
  },

  // Окно изменило ширину (поворот телефона, боковая панель) — пересчитать.
  onResize() {
    if (!this.doc || view.clientWidth === this.lastWidth) return;
    const anchor = this.capture();
    this.applyWidth();
    this.tops = null;
    this.restore(anchor);
    this.schedule();
  },

  // ---------- подсветка найденного ----------

  setMarks(marks, nowHit) {
    for (const i of this.painted) if (!marks.has(i)) this.boxes[i] && (this.boxes[i].querySelector('.marks').textContent = '');
    this.painted.clear();
    this.marks = marks;
    this.nowHit = nowHit;
    for (const i of this.near) this.paintMarks(i);
  },

  paintMarks(i) {
    const box = this.boxes[i];
    if (!box) return;
    const layer = box.querySelector('.marks');
    layer.textContent = '';
    const list = this.marks.get(i);
    if (!list) return;
    this.painted.add(i);
    for (const mark of list) {
      const r = rotateRect(mark, this.rotation);
      layer.append(h('i', {
        class: mark.hit === this.nowHit ? 'now' : null,
        style: 'left:' + (r.x * 100).toFixed(3) + '%;top:' + (r.y * 100).toFixed(3) + '%;width:' + (r.w * 100).toFixed(3) + '%;height:' + (r.h * 100).toFixed(3) + '%',
      }));
    }
  },

  // Показать найденное место: перейти на страницу и подвести его под глаза.
  showHit(hit, page, rect) {
    this.nowHit = hit;
    this.goTo(page);
    if (rect) {
      const r = rotateRect(rect, this.rotation), box = this.boxes[page];
      view.scrollTop = this.getTops()[page] + r.y * box.offsetHeight - view.clientHeight / 3;
      if (pagesEl.scrollWidth > view.clientWidth + 2) {
        view.scrollLeft = box.offsetLeft + (r.x + r.w / 2) * box.offsetWidth - view.clientWidth / 2;
      }
    }
    for (const i of this.near) this.paintMarks(i);
    this.paintMarks(page);
  },

  // ---------- жесты ----------

  initGestures() {
    const local = (clientX, clientY) => {
      const frame = view.getBoundingClientRect();
      return [clientX - frame.left, clientY - frame.top];
    };
    const spreadOf = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

    // Щипок двумя пальцами — масштаб; двойное касание — увеличить и вернуть;
    // одиночное касание — спрятать или показать панели.
    let pinch = null, start = null, lastTap = null, tapTimer = 0;
    view.addEventListener('touchstart', e => {
      if (e.touches.length === 2 && this.doc) {
        pinch = { distance: spreadOf(e.touches), zoom: this.zoom };
        start = null;
        e.preventDefault();
      } else if (e.touches.length === 1) {
        start = { x: e.touches[0].clientX, y: e.touches[0].clientY, at: Date.now() };
      }
    }, { passive: false });
    view.addEventListener('touchmove', e => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const [x, y] = local((e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2);
      this.setZoom(pinch.zoom * spreadOf(e.touches) / pinch.distance, x, y);
    }, { passive: false });
    view.addEventListener('touchend', e => {
      if (pinch) { if (e.touches.length < 2) pinch = null; start = null; return; }
      if (!start || !this.doc || e.target.closest('#welcome')) { start = null; return; }
      const touch = e.changedTouches[0];
      const still = Math.hypot(touch.clientX - start.x, touch.clientY - start.y) < 10 && Date.now() - start.at < 350;
      start = null;
      if (!still) return;
      const now = Date.now();
      if (lastTap && now - lastTap.at < 320 && Math.hypot(touch.clientX - lastTap.x, touch.clientY - lastTap.y) < 40) {
        clearTimeout(tapTimer);
        lastTap = null;
        const [x, y] = local(touch.clientX, touch.clientY);
        this.setZoom(this.zoom > 1.3 ? 1 : 2.2, x, y);
      } else {
        lastTap = { x: touch.clientX, y: touch.clientY, at: now };
        tapTimer = setTimeout(() => app.toggleReading(), 330);
      }
    });
    view.addEventListener('touchcancel', () => { pinch = null; start = null; });

    // Компьютер: Ctrl или ⌘ с колесом; щипок на трекпаде в Chrome приходит так же.
    view.addEventListener('wheel', e => {
      if (!(e.ctrlKey || e.metaKey) || !this.doc) return;
      e.preventDefault();
      const [x, y] = local(e.clientX, e.clientY);
      this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.012), x, y);
    }, { passive: false });

    // Щипок на трекпаде в Safari — отдельные события.
    let gestureZoom = 1;
    view.addEventListener('gesturestart', e => { e.preventDefault(); gestureZoom = this.zoom; });
    view.addEventListener('gesturechange', e => {
      e.preventDefault();
      if (pinch) return;                       // на телефоне этот щипок уже обработан выше
      const [x, y] = Number.isFinite(e.clientX) ? local(e.clientX, e.clientY) : [];
      this.setZoom(gestureZoom * e.scale, x, y);
    });
    view.addEventListener('gestureend', e => e.preventDefault());

    view.addEventListener('scroll', perFrame(() => {
      if (this.doc) this.setCurrent(this.pageAtEye());
    }), { passive: true });
    new ResizeObserver(() => this.onResize()).observe(view);
  },
};

viewer.settle = debounce(() => {
  viewer.settled = true;
  viewer.schedule();
  app.saveView();
}, 170);
