/**
 * Non-render-blocking, CSP-compliant loader for the marketing & auth font pairing
 * (`Readex Pro` + `IBM Plex Sans Arabic`).
 *
 * Core operational routes (`/pos`, `/m/:slug`, `/kds`, `/shifts`, etc.) rely exclusively
 * on self-hosted variable `Cairo` (`/fonts/cairo-arabic.woff2` & `/fonts/cairo-latin.woff2`)
 * so they open with 0 external font requests, 0ms render blocking, and 100% offline parity.
 */
const LANDING_FONTS_LINK_ID = 'nuzum-landing-fonts-css';
export const LANDING_FONTS_HREF =
  'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Readex+Pro:wght@500;600;700&display=swap';

export function ensureLandingFontsLoaded(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(LANDING_FONTS_LINK_ID)) return;

  const head = document.head;
  if (!head) return;

  if (!head.querySelector('link[rel="preconnect"][href="https://fonts.googleapis.com"]')) {
    const pre1 = document.createElement('link');
    pre1.rel = 'preconnect';
    pre1.href = 'https://fonts.googleapis.com';
    head.appendChild(pre1);
  }
  if (!head.querySelector('link[rel="preconnect"][href="https://fonts.gstatic.com"]')) {
    const pre2 = document.createElement('link');
    pre2.rel = 'preconnect';
    pre2.href = 'https://fonts.gstatic.com';
    pre2.crossOrigin = 'anonymous';
    head.appendChild(pre2);
  }

  const link = document.createElement('link');
  link.id = LANDING_FONTS_LINK_ID;
  link.rel = 'stylesheet';
  link.href = LANDING_FONTS_HREF;
  head.appendChild(link);
}
