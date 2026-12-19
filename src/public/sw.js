/**
 * Econova Show PWA Service Worker (Network-First, Realtime-Safe)
 * - Enables standalone full-screen PWA installation on iPadOS, Android, macOS, Windows, ChromeOS.
 * - NEVER intercepts Socket.IO, API calls, WebM/audio/video media streams, or slide uploads.
 */
const CACHE_NAME = 'econova-shell-v2';
const SHELL_ASSETS = [
    '/assets/icon-192.png',
    '/assets/icon-512.png',
    '/assets/logo-owl.png',
    '/assets/logo-text.png',
    '/econova-ui.css'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {}))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    if (
        url.pathname.startsWith('/socket.io') ||
        url.pathname.startsWith('/api/') ||
        url.pathname.startsWith('/slide_decks/') ||
        url.pathname.startsWith('/videos/') ||
        url.pathname.startsWith('/o27/media/') ||
        url.pathname.startsWith('/sounds/')
    ) {
        return;
    }
    // Network-first so every live update on VPS/LAN applies immediately
    event.respondWith(
        fetch(req).catch(() => caches.match(req))
    );
});
