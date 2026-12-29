/**
 * Econova Show PWA Service Worker (Ultra-Fast Reload Edition — v8)
 * - Cache-First (0ms reload!) for all versioned ?v= O27 stage scripts/CSS/HTML, fonts, Three.js, backdrops, sprites, icons.
 * - Stale-While-Revalidate for core static helper JS (/lang.js, /shared.js, /app.js, /qrcode.min.js) so reload never blocks on VPS RTT.
 * - Network-First for live SSR HTML (/screen.html, /overlay.html, /scoreboard.html, /contestant.html, /admin.html) so room state stays fresh.
 * - NEVER intercepts Socket.IO, API calls, WebM/audio/video streams, or slide uploads.
 */
const CACHE_NAME = 'econova-shell-v21';
const SHELL_ASSETS = [
    '/assets/icon-192.png',
    '/assets/icon-512.png',
    '/assets/logo-owl.png',
    '/assets/logo-text.png',
    '/assets/logo-owl-crimson.png?v=2',
    '/assets/logo-text-crimson.png?v=2',
    '/o27/media/bg_sapphire3d.webp?v=5',
    '/o27/media/bg_crimson3d.webp?v=5',
    '/o27/shared/fonts/broadcast-fonts.css',
    '/o27/shared/vendor/three.min.js',
    '/o27/shared/olympia3d-themes.css?v=4',
    '/o27/display-style.css?v=6',
    '/o27/overlay-style.css?v=6',
    '/o27/o27_host.css?v=5',
    '/o27/o27_host.js?v=14',
    '/o27/shared/olympia3d-scene.js?v=8',
    '/o27/shared/olympia3d-engine.js?v=7',
    '/o27/o27_bridge.js?v=11',
    '/econova-ui.css'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => Promise.allSettled(SHELL_ASSETS.map((u) => cache.add(u))))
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
        (url.pathname.startsWith('/o27/media/') && !url.pathname.startsWith('/o27/media/bg_') && !url.pathname.startsWith('/o27/media/sprites/')) ||
        url.pathname.startsWith('/sounds/')
    ) {
        return;
    }

    // 1. Versioned (?v=...) O27 assets, Three.js, backdrops, local fonts, sprites, brand icons -> Cache-First (0ms reload!)
    const hasVersionQuery = url.searchParams.has('v');
    const isCacheFirstAsset = (
        url.pathname === '/o27/shared/vendor/three.min.js' ||
        url.pathname.startsWith('/o27/media/bg_') ||
        url.pathname.startsWith('/o27/shared/fonts/') ||
        url.pathname.startsWith('/o27/media/sprites/') ||
        url.pathname.startsWith('/assets/') ||
        (url.pathname.startsWith('/o27/') && hasVersionQuery)
    );
    if (isCacheFirstAsset) {
        event.respondWith(
            caches.match(req).then((cached) => {
                if (cached) return cached;
                return fetch(req).then((resp) => {
                    if (resp && resp.ok) {
                        const clone = resp.clone();
                        caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
                    }
                    return resp;
                });
            })
        );
        return;
    }

    // 2. Unversioned shared static helper scripts/CSS -> Stale-While-Revalidate (instant paint + silent refresh)
    const isSwrAsset = (
        url.pathname === '/lang.js' ||
        url.pathname === '/shared.js' ||
        url.pathname === '/app.js' ||
        url.pathname === '/qrcode.min.js' ||
        url.pathname === '/econova-ui.css' ||
        url.pathname === '/v3_anim.css'
    );
    if (isSwrAsset) {
        event.respondWith(
            caches.match(req).then((cached) => {
                const netFetch = fetch(req).then((resp) => {
                    if (resp && resp.ok) {
                        const clone = resp.clone();
                        caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
                    }
                    return resp;
                }).catch(() => cached);
                return cached || netFetch;
            })
        );
        return;
    }

    // 3. SSR HTML pages -> Network-First so live room state & theme stay fresh
    event.respondWith(
        fetch(req).catch(() => caches.match(req))
    );
});
