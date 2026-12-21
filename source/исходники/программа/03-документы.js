/*
 * Часть 3: документы — PDF и DjVu под одним видом.
 *
 * Остальная программа не знает, какой формат открыт. У обоих классов одно
 * и то же:
 *   kind          'pdf' или 'djvu'
 *   pageCount     число страниц
 *   firstSize     размер первой страницы {w, h} в «экранных точках» (96 на дюйм)
 *   pageSize(i)   размер страницы i (счёт с нуля)
 *   render(i, pixelWidth, rotation, canvas)  нарисовать страницу на холсте
 *   pageText(i)   текст страницы и места кусков текста: {text, spans}
 *   outline()     оглавление: [{title, target, children}]
 *   resolve(target)  номер страницы (с нуля) для пункта оглавления
 *   close()       освободить память
 */

// Больше этого числа точек один холст в Safari на iPhone и iPad не держит:
// страница молча остаётся пустой. Поэтому крупнее не рисуем нигде.
const MAX_CANVAS_AREA = 16000000;

// ---------- PDF ----------

/*
 * PDF.js по умолчанию подгружает вспомогательные файлы (декодеры картинок
 * JPEG 2000 и JBIG2) по сети. У нас сети нет: они вшиты в файл, и эта
 * «фабрика» отдаёт их из памяти.
 */
class EmbeddedBinaryData {
  async fetch({ kind, filename }) {
    const bytes = kind === 'wasmUrl' ? ENV.embedded[filename] : null;
    if (!bytes) throw new Error('«' + filename + '» не вшит в Читальню');
    return bytes.slice();            // копия: PDF.js забирает переданные байты себе
  }
}

/*
 * Чтение PDF по частям. Журнал в PDF бывает на сотни мегабайт; целиком
 * в память телефона его класть незачем — PDF.js просит только нужные куски,
 * а мы вырезаем их из файла на диске.
 */
class FileRangeTransport extends pdfjs.PDFDataRangeTransport {
  constructor(blob) {
    super(blob.size, null);
    this.blob = blob;
    this.closed = false;
  }
  requestDataRange(begin, end) {
    readPatiently(() => this.blob.slice(begin, end).arrayBuffer()).then(
      buffer => { if (!this.closed) this.onDataRange(begin, new Uint8Array(buffer)); },
      err => {
        // Кусок так и не прочитался (диск отключён, файл не загружен из iCloud).
        // Молчать нельзя: PDF.js ждал бы этот кусок вечно.
        console.warn('Читальня: не прочитался кусок файла', err);
        if (!this.closed && this.onFail) this.onFail(err);
      });
  }
  abort() { this.closed = true; }
}

class PdfDoc {
  static async open(blob) {
    const common = {
      BinaryDataFactory: EmbeddedBinaryData,
      useWorkerFetch: false,
      wasmUrl: 'встроено/',          // само значение не используется, но без него PDF.js не станет звать декодеры
      verbosity: pdfjs.VerbosityLevel.ERRORS,
    };
    /*
     * Фоновый поток для разбора PDF запускаем сами и отдаём PDF.js готовым.
     * Если доверить запуск самому PDF.js, то в файле, открытом с диска, он
     * строит поток через промежуточную «обёртку», и в Safari такой поток
     * не отвечает никогда — документ не открывается. Свой поток на каждый
     * документ заодно возвращает всю память при закрытии документа.
     * Если потоков нет вовсе, распаковщик уже переключил PDF.js на основной.
     */
    const thread = ENV.threads.module ? new Worker(ENV.pdfThreadAddress, { type: 'module' }) : null;
    const worker = thread ? new pdfjs.PDFWorker({ port: thread }) : null;
    if (worker) common.worker = worker;
    const release = () => {
      try { if (worker) worker.destroy(); } catch (err) { console.warn(err); }
      if (thread) thread.terminate();
    };
    const transport = new FileRangeTransport(blob);
    let task, pdf;
    try {
      try {
        // Открытие ждёт либо PDF.js, либо отказа чтения файла — что случится раньше.
        const unreadable = new Promise((_, reject) => { transport.onFail = reject; });
        unreadable.catch(() => {});
        task = pdfjs.getDocument({ ...common, range: transport, disableAutoFetch: true, disableStream: true, rangeChunkSize: 262144 });
        pdf = await Promise.race([task.promise, unreadable]);
      } catch (err) {
        if (err && err.name === 'PasswordException') throw new Error('документ закрыт паролем');
        try { task.destroy(); } catch (e) { console.warn(e); }
        // Чтение по частям не удалось (редкие повреждённые файлы) — читаем целиком.
        console.warn('Читальня: PDF не открылся по частям, читаю целиком', err);
        task = pdfjs.getDocument({ ...common, data: new Uint8Array(await blob.arrayBuffer()) });
        pdf = await task.promise;
      }
    } catch (err) {
      release();
      throw err;
    }
    // Документ открыт. Если файл перестанет читаться позже — сказать об этом один раз.
    let warned = false;
    transport.onFail = () => {
      if (warned) return;
      warned = true;
      toast('Файл перестал читаться: проверьте, что диск подключён, а файл из iCloud загружен на устройство.', 8000);
    };
    const doc = new PdfDoc();
    doc.kind = 'pdf';
    doc.release = release;
    doc.task = task;
    doc.pdf = pdf;
    doc.pageCount = pdf.numPages;
    doc.renders = new Map();
    doc.firstSize = await doc.pageSize(0);
    return doc;
  }

  async pageSize(i) {
    const page = await this.pdf.getPage(i + 1);
    const view = page.getViewport({ scale: 96 / 72 });   // PDF меряет в пунктах, 72 на дюйм
    return { w: view.width, h: view.height };
  }

  async render(i, pixelWidth, rotation, canvas) {
    const page = await this.pdf.getPage(i + 1);
    const turn = (page.rotate + rotation) % 360;
    const base = page.getViewport({ scale: 1, rotation: turn });
    const viewport = page.getViewport({ scale: pixelWidth / base.width, rotation: turn });
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const task = page.render({ canvas, viewport });
    this.renders.set(canvas, task);
    try { await task.promise; } finally { this.renders.delete(canvas); }
  }

  // Прервать рисование, которое уже не нужно (страницу пролистали).
  cancel(canvas) {
    const task = this.renders.get(canvas);
    if (task) task.cancel();
  }

  async pageText(i) {
    const page = await this.pdf.getPage(i + 1);
    const view = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    let text = '';
    const spans = [];
    for (const item of content.items) {
      if (typeof item.str !== 'string') continue;
      if (item.str) {
        const start = text.length;
        text += item.str;
        spans.push({ start, end: text.length, ...pdfItemRect(item, view) });
      }
      if (item.hasEOL) text += '\n';
    }
    return { text, spans };
  }

  async outline() {
    const items = await this.pdf.getOutline();
    const convert = item => ({ title: item.title || '', target: item.dest, children: (item.items || []).map(convert) });
    return (items || []).map(convert);
  }

  async resolve(target) {
    try {
      let dest = target;
      if (typeof dest === 'string') dest = await this.pdf.getDestination(dest);
      if (!Array.isArray(dest)) return null;
      const ref = dest[0];
      if (typeof ref === 'number') return ref;
      if (ref && typeof ref === 'object') return await this.pdf.getPageIndex(ref);
    } catch (err) { console.warn('Читальня: пункт оглавления не разобран', err); }
    return null;
  }

  close() {
    for (const task of this.renders.values()) task.cancel();
    // Сначала PDF.js завершает свои дела, потом останавливается поток.
    Promise.resolve(this.task.destroy()).catch(() => {}).then(() => this.release());
  }
}

/*
 * Место куска текста PDF на странице. PDF.js даёт матрицу [a b c d e f]:
 * (e, f) — начало базовой линии, (a, b) — направление строки, (c, d) —
 * направление «вверх». Берём четыре угла (с запасом вниз под хвостики букв),
 * переводим в координаты страницы и берём охватывающий прямоугольник.
 */
function pdfItemRect(item, view) {
  const [a, b, c, d, e, f] = item.transform;
  const along = Math.hypot(a, b) || 1, up = Math.hypot(c, d) || 1;
  const ux = a / along, uy = b / along, vx = c / up, vy = d / up;
  const height = item.height || up, width = item.width;
  const low = -0.22 * height, high = 0.85 * height;
  const corners = [
    [e + vx * low, f + vy * low], [e + ux * width + vx * low, f + uy * width + vy * low],
    [e + vx * high, f + vy * high], [e + ux * width + vx * high, f + uy * width + vy * high],
  ].map(([x, y]) => view.convertToViewportPoint(x, y));
  const xs = corners.map(p => p[0]), ys = corners.map(p => p[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys);
  const w = Math.max(...xs) - x0, hgt = Math.max(...ys) - y0;
  return { x: x0 / view.width, y: y0 / view.height, w: w / view.width, h: hgt / view.height, vertical: hgt > w * 2 && item.str.length > 1 };
}

// ---------- DjVu ----------

/*
 * Два способа работать с DjVu.js.
 * Обычный — в фоновом потоке: декодирование страницы занимает до пары секунд,
 * и окно в это время остаётся отзывчивым. Запасной — прямо в основном потоке:
 * окно на время декодирования замирает, зато работает там, где браузер
 * не разрешает фоновые потоки (такое бывает у страниц, открытых с диска).
 * У обоих одинаковые действия; номера страниц здесь считаются с единицы.
 */
class DjvuBackground {
  static async start(blob) {
    const me = new DjvuBackground();
    me.worker = new DjVu.Worker();
    try {
      // Если поток молча не запустился, ответа не будет никогда — ждём не дольше 20 секунд.
      await Promise.race([
        me.worker.createDocument(await blob.arrayBuffer()),
        new Promise((_, reject) => setTimeout(() => reject(new Error('фоновый поток не ответил')), 20000)),
      ]);
    } catch (err) {
      me.worker.terminate();
      throw err;
    }
    // Остановленный поток уже ничего не ответит, и ждущие его задания повисли бы
    // навсегда. Поэтому каждое задание ждёт ещё и «закрытия»: закрыли документ —
    // все незавершённые задания сразу завершаются отказом.
    me.closed = new Promise((_, reject) => { me.abort = reject; });
    me.closed.catch(() => {});
    return me;
  }
  ask(task) { return Promise.race([task.run(), this.closed]); }
  sizes() { return this.ask(this.worker.doc.getPagesSizes()); }
  image(n) { return this.ask(this.worker.doc.getPage(n).getImageData()); }
  zones(n) { return this.ask(this.worker.doc.getPage(n).getNormalizedTextZones()); }
  contents() { return this.ask(this.worker.doc.getContents()); }
  pageByUrl(url) { return this.ask(this.worker.doc.getPageNumberByUrl(url)); }
  close() {
    this.abort(new Error('документ закрыт'));
    this.worker.terminate();
  }
}

class DjvuDirect {
  static async start(blob) {
    const me = new DjvuDirect();
    me.doc = new DjVu.Document(await blob.arrayBuffer());
    return me;
  }
  async sizes() { return this.doc.getPagesSizes(); }
  async image(n) { await pause(0); return (await this.doc.getPage(n)).getImageData(); }
  async zones(n) { return (await this.doc.getPage(n)).getNormalizedTextZones(); }
  async contents() { return this.doc.getContents(); }
  async pageByUrl(url) { return this.doc.getPageNumberByUrl(url); }
  close() { this.doc = null; }
}

class DjvuDoc {
  static async open(blob) {
    let engine = null, mode = 'в фоновом потоке';
    if (ENV.threads.plain) {                     // распаковщик при запуске проверил, работают ли потоки
      try { engine = await DjvuBackground.start(blob); }
      catch (err) { console.warn('Читальня: DjVu в фоновом потоке не открылся, пробую в основном', err); }
    }
    if (!engine) {
      mode = 'в основном потоке';
      engine = await DjvuDirect.start(blob);     // если и так не вышло — ошибка уйдёт наверх: файл негоден
    }
    try {
      const doc = new DjvuDoc();
      doc.kind = 'djvu';
      doc.engine = engine;
      doc.mode = mode;
      doc.sizes = await engine.sizes();
      doc.pageCount = doc.sizes.length;
      if (!doc.pageCount) throw new Error('в документе нет страниц');
      doc.firstSize = await doc.pageSize(0);
      return doc;
    } catch (err) {
      engine.close();
      throw err;
    }
  }

  async pageSize(i) {
    const size = this.sizes[i];
    const dpi = size.dpi > 0 ? size.dpi : 300;
    return { w: size.width / dpi * 96, h: size.height / dpi * 96 };
  }

  async render(i, pixelWidth, rotation, canvas) {
    // Страница декодируется целиком, в полном размере скана; до нужного размера
    // её уменьшает drawImageData.
    const image = await this.engine.image(i + 1);
    drawImageData(image, pixelWidth, rotation, canvas);
  }

  // Задание, уже отданное рабочему потоку DjVu.js, остановить нельзя;
  // лишних заданий просто не создаём (см. очередь в просмотре).
  cancel() {}

  async pageText(i) {
    const zones = await this.engine.zones(i + 1);
    const size = this.sizes[i];
    let text = '';
    const spans = [];
    let previous = null;
    for (const zone of zones || []) {
      const word = (zone.text || '').trim();
      if (!word) continue;
      if (previous) {
        // Слова идут слева направо; если следующее началось левее или заметно
        // ниже — началась новая строка. Это нужно для склейки переносов.
        const newLine = zone.x < previous.x || zone.y > previous.y + previous.height * 0.7;
        text += newLine ? '\n' : ' ';
      }
      const start = text.length;
      text += word;
      spans.push({ start, end: text.length, x: zone.x / size.width, y: zone.y / size.height, w: zone.width / size.width, h: zone.height / size.height });
      previous = zone;
    }
    return { text, spans };
  }

  async outline() {
    const items = await this.engine.contents();
    const convert = item => ({ title: item.description || '', target: item.url, children: (item.children || []).map(convert) });
    return (items || []).map(convert);
  }

  async resolve(target) {
    if (!target) return null;
    const number = await this.engine.pageByUrl(target);
    return number ? number - 1 : null;
  }

  close() { this.engine.close(); }
}

/*
 * Уменьшение картинки в целое число раз усреднением квадратов точек.
 * Скан журнала — это чёрные буквы на белом; если уменьшать его «как есть»,
 * тонкие линии рвутся. Усреднение даёт серые края и ровные буквы.
 */
function boxDownscale(image, factor) {
  const sw = image.width, dw = Math.floor(sw / factor), dh = Math.floor(image.height / factor);
  const src = image.data, out = new Uint8ClampedArray(dw * dh * 4), area = factor * factor;
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0;
      for (let yy = 0; yy < factor; yy++) {
        let p = ((y * factor + yy) * sw + x * factor) * 4;
        for (let xx = 0; xx < factor; xx++, p += 4) { r += src[p]; g += src[p + 1]; b += src[p + 2]; }
      }
      const q = (y * dw + x) * 4;
      out[q] = r / area; out[q + 1] = g / area; out[q + 2] = b / area; out[q + 3] = 255;
    }
  }
  return new ImageData(out, dw, dh);
}

/*
 * Кладёт декодированную страницу на холст нужной ширины с поворотом.
 * pixelWidth — желаемая ширина на экране в точках экрана (после поворота).
 */
function drawImageData(image, pixelWidth, rotation, canvas) {
  const sideways = rotation % 180 !== 0;
  const shownWidth = sideways ? image.height : image.width;
  const scale = Math.min(1, pixelWidth / shownWidth);
  // Сначала грубо — в целое число раз (и обязательно до размера, который
  // выдержит временный холст), потом точно — средствами браузера.
  let factor = Math.max(1, Math.floor(1 / scale));
  while ((image.width / factor) * (image.height / factor) > MAX_CANVAS_AREA) factor++;
  const small = factor > 1 ? boxDownscale(image, factor) : image;
  const temp = document.createElement('canvas');
  temp.width = small.width;
  temp.height = small.height;
  temp.getContext('2d').putImageData(small, 0, 0);
  const rest = Math.min(1, scale * factor);
  const w = Math.max(1, Math.round(small.width * rest)), hgt = Math.max(1, Math.round(small.height * rest));
  canvas.width = sideways ? hgt : w;
  canvas.height = sideways ? w : hgt;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(rotation * Math.PI / 180);
  ctx.drawImage(temp, -w / 2, -hgt / 2, w, hgt);
  temp.width = temp.height = 0;      // сразу вернуть память: на iPhone её мало
}

// ---------- открытие по содержимому ----------

/*
 * Формат определяется по первым байтам файла, а не по расширению: имя
 * на телефоне может прийти любым. PDF начинается с «%PDF», DjVu — с «AT&TFORM».
 */
async function openDocument(blob, name, onWait) {
  const head = new Uint8Array(await readPatiently(() => blob.slice(0, 1024).arrayBuffer(), onWait));
  const start = String.fromCharCode(...head.subarray(0, 8));
  const asText = String.fromCharCode(...head);
  if (start.startsWith('AT&TFORM')) return DjvuDoc.open(blob);
  if (asText.includes('%PDF-')) return PdfDoc.open(blob);
  const kind = docKind(name || '');
  if (kind === 'djvu') return DjvuDoc.open(blob);
  if (kind === 'pdf') return PdfDoc.open(blob);
  throw new Error('это не PDF и не DjVu');
}
