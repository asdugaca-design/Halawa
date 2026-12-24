import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'path';

export default defineConfig({
  plugins: [react(), VitePWA({
    registerType: 'autoUpdate',
    injectRegister: 'script-defer',
    manifest: {
      name: 'حلويات POS SaaS | نظام نقاط البيع والمنيو السحابي',
      short_name: 'حلويات POS',
      description: 'نظام نقاط بيع سحابي للمطاعم والمقاهي يعمل بدون إنترنت مع منيو QR وشاشة مطبخ KDS وفوترة ZATCA',
      theme_color: '#1E4D3B',
      background_color: '#F6F7F4',
      display: 'standalone',
      dir: 'rtl',
      lang: 'ar',
      // Keeps the identity of copies already installed, which was their old start address
      id: '/pos',
      start_url: '/home',
      icons: [
        {
          src: '/pwa-192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/pwa-512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any',
        },
        {
          src: '/pwa-512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        },
        {
          src: '/pwa-192.svg',
          sizes: '192x192',
          type: 'image/svg+xml',
          purpose: 'any',
        },
        {
          src: '/pwa-512.svg',
          sizes: '512x512',
          type: 'image/svg+xml',
          purpose: 'any',
        },
      ],
    },
    workbox: {
      // Precache app shell & JS/CSS bundles so Offline-First POS never white-screens after updates or on unvisited routes
      globPatterns: ['index.html', '**/*.{js,css,svg,png,woff2}'],
      // Manifest & manifest icons are injected automatically by vite-plugin-pwa (avoid duplicate Workbox precache entries)
      globIgnores: [
        '**/manifest.webmanifest',
        '**/pwa-192.svg',
        '**/pwa-512.svg',
        '**/pwa-192.png',
        '**/pwa-512.png',
        '**/LandingPage-*.js',
        '**/AdminPortalPage-*.js',
        '**/bwip-js-*.js',
      ],
      maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
      cleanupOutdatedCaches: true,
      // Without these a new version waits until every open tab is closed, so reloading a cashier screen kept the old one.
      // A screen still running the old files reloads itself on the first missing one (see main.tsx); its cart is kept.
      skipWaiting: true,
      clientsClaim: true,
      navigateFallback: '/index.html',
      navigateFallbackDenylist: [/^\/api\//, /^\/assets\//],
      runtimeCaching: [
        {
          // Narrow NetworkOnly to Supabase APIs so public Storage menu images hit menu-images-cache
          urlPattern: /^https:\/\/[^/]+\.supabase\.co\/(rest|auth|realtime|functions)\/v1\/.*/i,
          handler: 'NetworkOnly',
        },
        {
          urlPattern: ({ url, request }) =>
            url.pathname.startsWith('/assets/') &&
            (request.destination === 'script' || request.destination === 'style'),
          handler: 'CacheFirst',
          options: {
            cacheName: 'nuzum-hashed-assets',
            cacheableResponse: { statuses: [0, 200] },
            expiration: { maxEntries: 80, maxAgeSeconds: 60 * 60 * 24 * 30 },
          },
        },
        {
          urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
          handler: 'StaleWhileRevalidate',
          options: {
            cacheName: 'google-fonts-stylesheets',
            expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 30 },
          },
        },
        {
          urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
          handler: 'CacheFirst',
          options: {
            cacheName: 'google-fonts-webfonts',
            cacheableResponse: { statuses: [0, 200] },
            expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 },
          },
        },
        {
          urlPattern: ({ request }) => request.destination === 'image',
          handler: 'StaleWhileRevalidate',
          options: {
            cacheName: 'menu-images-cache',
            cacheableResponse: { statuses: [0, 200] },
            expiration: { maxEntries: 150, maxAgeSeconds: 60 * 60 * 24 * 14 },
          },
        },
      ],
    },
  })],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  build: {
    target: 'es2020',
    cssCodeSplit: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react') || id.includes('node_modules/react-dom') || id.includes('node_modules/react-router')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/dexie')) {
            return 'vendor-dexie';
          }
          if (id.includes('node_modules/@supabase')) {
            return 'vendor-supabase';
          }
          if (id.includes('node_modules/zustand')) {
            return 'vendor-state';
          }
          if (id.includes('node_modules/zod')) {
            return 'vendor-zod';
          }
          if (id.includes('node_modules/qrcode')) {
            return 'vendor-qr';
          }
        },
      },
    },
  },
});