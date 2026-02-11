/**
 * sw.js — Service Worker for File Transfer App
 * Versioned cache, relative URLs, subdirectory-safe
 */

const CACHE_NAME = 'ftapp-cache-v1';

const ASSETS_TO_CACHE = [
    './',
    './index.html',
    './sender.html',
    './receiver.html',
    './css/style.css',
    './js/common.js',
    './js/app.js',
    './js/sender.js',
    './js/receiver.js',
    './manifest.json',
    './assets/icons/icon-192.png',
    './assets/icons/icon-512.png',
    './assets/images/logo.png'
];

// ============================================================
// INSTALL — Cache static assets only
// ============================================================

self.addEventListener('install', (event) => {
    console.log('[SW] Install — caching static assets');
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(ASSETS_TO_CACHE))
            .then(() => self.skipWaiting())
            .catch((err) => {
                console.error('[SW] Cache addAll failed:', err);
                // Continue even if some assets fail to cache
                return self.skipWaiting();
            })
    );
});

// ============================================================
// ACTIVATE — Clean old caches
// ============================================================

self.addEventListener('activate', (event) => {
    console.log('[SW] Activate — cleaning old caches');
    event.waitUntil(
        caches.keys()
            .then((keys) =>
                Promise.all(
                    keys
                        .filter((key) => key !== CACHE_NAME)
                        .map((key) => {
                            console.log('[SW] Deleting old cache:', key);
                            return caches.delete(key);
                        })
                )
            )
            .then(() => self.clients.claim())
    );
});

// ============================================================
// FETCH — Cache-first for static assets, network-first otherwise
// Never cache WebRTC data or dynamic payloads
// ============================================================

self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);

    // Skip non-GET requests
    if (event.request.method !== 'GET') return;

    // Skip external resources (CDN, WebRTC signaling, etc.)
    if (url.origin !== self.location.origin) return;

    // Only cache HTML, CSS, JS, and image assets
    const isStaticAsset =
        url.pathname.endsWith('.html') ||
        url.pathname.endsWith('.css') ||
        url.pathname.endsWith('.js') ||
        url.pathname.endsWith('.png') ||
        url.pathname.endsWith('.json') ||
        url.pathname.endsWith('/');

    if (!isStaticAsset) return;

    event.respondWith(
        caches.match(event.request)
            .then((cachedResponse) => {
                if (cachedResponse) {
                    return cachedResponse;
                }
                return fetch(event.request)
                    .then((networkResponse) => {
                        // Only cache successful responses for our own origin
                        if (networkResponse && networkResponse.status === 200) {
                            const responseToCache = networkResponse.clone();
                            caches.open(CACHE_NAME).then((cache) => {
                                cache.put(event.request, responseToCache);
                            });
                        }
                        return networkResponse;
                    });
            })
            .catch(() => {
                // Offline fallback for navigation
                if (event.request.mode === 'navigate') {
                    return caches.match('./index.html');
                }
            })
    );
});
