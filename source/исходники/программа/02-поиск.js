/*
 * Часть 2: поиск по тексту страницы.
 *
 * Текст страницы «сворачивается» перед сравнением, чтобы находилось то, что
 * человек считает тем же словом:
 *   - регистр не важен;
 *   - «ё» и «е» — одна буква («самолёт» находит «самолет» и наоборот);
 *   - слово, разорванное переносом в конце строки («само-» / «лёт»), склеивается;
 *   - любые пробелы и переводы строк считаются одним пробелом.
 * Вместе со свёрнутым текстом хранится карта: какой букве исходного текста
 * соответствует каждая буква свёрнутого — по ней потом ищутся места на странице.
 */

const LETTER = /\p{L}/u;
const HYPHENS = '-\u2010\u2011\u00AC';   // дефис, типографские дефисы и «¬» из старых распознавалок

function foldText(source) {
  const out = [];
  const map = [];
  const n = source.length;
  let lastWasSpace = true;
  for (let i = 0; i < n; i++) {
    const ch = source[i];
    if (ch === '\u00AD') continue;                       // мягкий перенос: невидимый знак
    if (HYPHENS.includes(ch) && out.length && LETTER.test(out[out.length - 1])) {
      // Дефис, за ним конец строки, за ним буква — это перенос слова: пропускаем
      // и дефис, и разрыв строки.
      let j = i + 1, sawBreak = false;
      while (j < n && /\s/.test(source[j])) {
        if (source[j] === '\n' || source[j] === '\r') sawBreak = true;
        j++;
      }
      if (sawBreak && j < n && LETTER.test(source[j])) { i = j - 1; continue; }
    }
    if (/\s/.test(ch)) {
      if (!lastWasSpace) { out.push(' '); map.push(i); lastWasSpace = true; }
      continue;
    }
    let low = ch.toLowerCase();
    if (low === 'ё') low = 'е';
    for (const c of low) { out.push(c); map.push(i); }
    lastWasSpace = false;
  }
  return { text: out.join(''), map };
}

// Запрос сворачивается по тем же правилам, что и текст.
const foldQuery = query => foldText(query).text.trim();

/*
 * Все вхождения запроса в свёрнутом тексте.
 * Возвращает отрезки [начало, конец) в координатах ИСХОДНОГО текста страницы.
 */
function findInFolded(folded, query) {
  const found = [];
  if (!query) return found;
  let from = 0;
  for (;;) {
    const at = folded.text.indexOf(query, from);
    if (at < 0) break;
    const start = folded.map[at];
    const end = folded.map[at + query.length - 1] + 1;
    found.push([start, end]);
    from = at + Math.max(1, query.length);
  }
  return found;
}

/*
 * Прямоугольники на странице для отрезка текста [start, end).
 * spans — куски текста страницы с их местом: {start, end, x, y, w, h}
 * (доли ширины и высоты страницы, начало в левом верхнем углу).
 * Если отрезок занимает только часть куска, прямоугольник сужается
 * пропорционально числу букв — точнее без шрифта не узнать, а для
 * подсветки этого достаточно.
 */
function rectsForRange(spans, start, end) {
  const rects = [];
  for (const span of spans) {
    if (span.end <= start) continue;
    if (span.start >= end) break;
    const length = span.end - span.start;
    const a = (Math.max(start, span.start) - span.start) / length;
    const b = (Math.min(end, span.end) - span.start) / length;
    if (span.vertical) rects.push({ x: span.x, y: span.y + span.h * a, w: span.w, h: span.h * (b - a) });
    else rects.push({ x: span.x + span.w * a, y: span.y, w: span.w * (b - a), h: span.h });
  }
  return rects;
}

// Кусочек текста вокруг найденного места — для списка результатов.
function snippetAround(source, start, end, radius = 34) {
  const clean = s => s.replace(/\s+/g, ' ');
  const left = Math.max(0, start - radius), right = Math.min(source.length, end + radius);
  return {
    before: (left > 0 ? '…' : '') + clean(source.slice(left, start)),
    match: clean(source.slice(start, end)),
    after: clean(source.slice(end, right)) + (right < source.length ? '…' : ''),
  };
}
