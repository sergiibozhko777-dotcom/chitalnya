/*
 * Часть 9: проверка устройства.
 *
 * В файл вшиты два крошечных пробных документа — PDF и DjVu. По кнопке
 * «Проверить устройство» (меню «Ещё» → «О программе») программа открывает их
 * и рисует по странице, не трогая открытый документ. Так на любом телефоне
 * или планшете за пару секунд видно, что работает, а что нет.
 */

async function deviceCheck() {
  const lines = [];
  const add = (name, ok, detail) => lines.push({ name, ok, detail });

  // Страница считается нарисованной, если на ней есть и светлые, и тёмные точки.
  const painted = canvas => {
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0, light = 0;
    for (let p = 0; p < data.length; p += 16) {
      const level = data[p] + data[p + 1] + data[p + 2];
      if (level < 240) dark++; else if (level > 450) light++;
    }
    return dark > 20 && light > 20;
  };

  add('Программа', true, 'версия ' + ENV.version + ', распаковалась');
  add('Память для закладок', !store.memoryOnly,
    store.memoryOnly ? 'браузер её не даёт: закладки проживут до закрытия страницы' : 'доступна');

  const threads = ENV.threads.plain && ENV.threads.module;
  add('Фоновые потоки', true, threads ? 'есть: окно не замирает, пока рисуется страница'
    : 'нет: программа работает, но окно ненадолго замирает, пока рисуется страница');

  // Ни одна проверка не должна ждать вечно: 25 секунд — и считаем, что не вышло.
  const inTime = promise => Promise.race([promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('нет ответа за 25 секунд')), 25000))]);

  for (const [label, file, kind] of [['PDF', 'proba.pdf', PdfDoc], ['DjVu', 'proba.djvu', DjvuDoc]]) {
    let doc = null;
    const canvas = document.createElement('canvas');
    try {
      const started = performance.now();
      doc = await inTime(kind.open(new Blob([ENV.embedded[file]])));
      await inTime(doc.render(0, 480, 0, canvas));
      const ms = Math.round(performance.now() - started);
      let ok = painted(canvas);
      let detail = ok ? 'открылся и нарисовался за ' + ms + ' мс' : 'открылся, но страница пустая';
      if (label === 'DjVu') detail += ', ' + doc.mode;
      if (label === 'PDF') {
        const readable = (await doc.pageText(0)).text.includes('Chitalnya');
        detail += readable ? ', текст читается' : ', текст не читается';
        ok = ok && readable;
      }
      add(label, ok, detail);
    } catch (err) {
      add(label, false, 'ошибка: ' + (err && err.message || err));
    } finally {
      canvas.width = canvas.height = 0;
      if (doc) { try { doc.close(); } catch (err) { console.warn(err); } }
    }
  }

  const hasHandle = typeof window.showDirectoryPicker === 'function';
  const hasFolderInput = 'webkitdirectory' in document.createElement('input');
  add('Выбор папки целиком', hasHandle || hasFolderInput,
    hasHandle ? 'есть, и папка запоминается между запусками'
      : hasFolderInput ? 'есть (папку нужно показывать при каждом запуске)'
        : 'нет: открывайте файлы — по одному или несколько сразу');

  if (location.protocol === 'https:') {
    const saved = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
    add('Работа без интернета', saved, saved ? 'страница сохранена на устройстве'
      : 'страница ещё не сохранена: откройте её ещё раз при включённом интернете');
  } else {
    add('Работа без интернета', true, location.protocol === 'file:' ? 'страница открыта с диска — интернет не нужен' : 'страница открыта не с сайта — проверять нечего');
  }

  // Каталог хранится в памяти браузера; если её не дали, папки не запомнятся.
  let memory = false;
  try {
    await handleBox.set('проба', 1);
    memory = (await handleBox.get('проба')) === 1;
  } catch (err) { console.warn(err); }
  add('Память каталога', memory, !memory ? 'браузер не даёт: папки придётся показывать заново при каждом запуске'
    : library.roots.size ? 'запомнено: ' + plural(library.roots.size, 'папка', 'папки', 'папок') + ', ' + plural(library.entries.length, 'документ', 'документа', 'документов')
      : 'работает, каталог пока пуст');

  add('Экран', true, window.innerWidth + '×' + window.innerHeight + ' точек, чёткость ×' + (window.devicePixelRatio || 1));
  return lines;
}

/*
 * Адрес с «#selfcheck» запускает проверку сразу при открытии. Нужен
 * разработчику: так проверяется файл, открытый прямо с диска. Итог можно
 * отправить только проверочному серверу на этом же компьютере.
 */
(async () => {
  const match = /^#selfcheck(?:=(.*))?$/.exec(decodeURIComponent(location.hash));
  if (!match) return;
  const lines = await deviceCheck();
  const report = match[1];
  if (report && /^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(report)) {
    try { await fetch(report, { method: 'POST', mode: 'no-cors', body: JSON.stringify({ agent: navigator.userAgent, page: location.protocol, lines }) }); }
    catch (err) { console.warn(err); }
  }
  dialog({
    title: lines.every(line => line.ok) ? 'Проверка устройства: всё работает' : 'Проверка устройства: есть замечания',
    okOnly: true, okText: 'Закрыть',
    text: lines.map(line => (line.ok ? '✓ ' : '✗ ') + line.name + ' — ' + line.detail),
  });
})();
