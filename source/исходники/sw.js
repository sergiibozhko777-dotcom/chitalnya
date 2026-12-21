/*
 * Читальня: служебный скрипт для работы без интернета.
 *
 * Нужен только странице, открытой с сайта (значок на экране «Домой» iPhone
 * и iPad). При первом открытии он сохраняет страницу в памяти устройства,
 * после чего она открывается и без сети. Файлу, открытому с диска, он не нужен.
 *
 * Метка версии ниже подставляется при сборке: изменилась страница —
 * изменилась метка — устройство скачает новую версию при следующем
 * открытии с интернетом.
 */
const CACHE = 'chitalnya-{{ОТПЕЧАТОК}}';
const FILES = ['./', './index.html', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(names => Promise.all(names.filter(name => name !== CACHE).map(name => caches.delete(name))))
      .then(() => self.clients.claim()));
});

// Сначала сохранённое, сеть — только если сохранённого нет.
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then(saved => saved || fetch(event.request)));
});
