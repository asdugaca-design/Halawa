function normalizeHexColor(hex: string | null | undefined, fallback: string): string {
  const raw = String(hex || '').trim().replace(/^#/, '');
  const expanded =
    raw.length === 3 && /^[0-9a-fA-F]{3}$/.test(raw)
      ? raw
          .split('')
          .map((c) => c + c)
          .join('')
      : raw;
  if (/^[0-9a-fA-F]{6}$/.test(expanded)) {
    return `#${expanded.toUpperCase()}`;
  }
  return fallback;
}

export function hexToRgbTuple(hex: string): [number, number, number] {
  const safeHex = normalizeHexColor(hex, '#1E4D3B').slice(1);
  const num = parseInt(safeHex, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function mixRgb(
  rgb: [number, number, number],
  target: [number, number, number],
  ratio: number
): [number, number, number] {
  return rgb.map((c, idx) => Math.round(c + (target[idx] - c) * ratio)) as [number, number, number];
}

export function applyBrandTheme(primaryHex: string, accentHex: string): void {
  if (typeof document === 'undefined') return;
  const safePrimary = normalizeHexColor(primaryHex, '#1E4D3B');
  const safeAccent = normalizeHexColor(accentHex, '#D97706');
  const pRgb = hexToRgbTuple(safePrimary);
  const aRgb = hexToRgbTuple(safeAccent);

  const pLight = mixRgb(pRgb, [255, 255, 255], 0.16);
  const pSoft = mixRgb(pRgb, [255, 255, 255], 0.89);
  const pDark = mixRgb(pRgb, [0, 0, 0], 0.24);

  const aLight = mixRgb(aRgb, [255, 255, 255], 0.84);
  const aDark = mixRgb(aRgb, [0, 0, 0], 0.24);

  const root = document.documentElement;
  root.style.setProperty('--primary', safePrimary);
  root.style.setProperty('--accent', safeAccent);
  root.style.setProperty('--primary-rgb', pRgb.join(' '));
  root.style.setProperty('--primary-light-rgb', pLight.join(' '));
  root.style.setProperty('--primary-soft-rgb', pSoft.join(' '));
  root.style.setProperty('--primary-dark-rgb', pDark.join(' '));
  root.style.setProperty('--accent-rgb', aRgb.join(' '));
  root.style.setProperty('--accent-light-rgb', aLight.join(' '));
  root.style.setProperty('--accent-dark-rgb', aDark.join(' '));
}

const THEME_PREF_KEY = 'nuzum_dark_slate_mode_v1';

export function getSavedDarkSlateMode(): boolean {
  try {
    return localStorage.getItem(THEME_PREF_KEY) === '1';
  } catch {
    return false;
  }
}

export function applyDarkSlateMode(enabled: boolean): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark-slate', enabled);
  const metaScheme = document.querySelector('meta[name="color-scheme"]');
  if (metaScheme) {
    metaScheme.setAttribute('content', enabled ? 'dark' : 'light');
  }
  try {
    localStorage.setItem(THEME_PREF_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage quota errors
  }
}
