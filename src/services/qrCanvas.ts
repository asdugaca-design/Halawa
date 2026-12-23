import type { QRDesignConfig, Tenant } from '../contracts/types';

export interface QrCardPalette {
  bgStart: string;
  bgEnd: string;
  border: string;
  text: string;
  subText: string;
  pillBg: string;
  pillText: string;
  logoBg: string;
  topBar: string | null;
}

function pickAccessiblePillText(bgHex: string): string {
  const clean = String(bgHex || '').trim().replace(/^#/, '');
  const hex =
    clean.length === 3 && /^[0-9a-fA-F]{3}$/.test(clean)
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return '#FFFFFF';
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const contrastWhite = 1.05 / (lum + 0.05);
  return contrastWhite >= 4.5 ? '#FFFFFF' : '#111827';
}

export function getQrCardPalette(
  cfg: QRDesignConfig,
  primary = '#1E4D3B',
  accent = '#D97706'
): QrCardPalette {
  const accentText = pickAccessiblePillText(accent);
  const primaryText = pickAccessiblePillText(primary);
  switch (cfg.cardTheme) {
    case 'minimal_white':
      return {
        bgStart: '#FFFFFF',
        bgEnd: '#FFFFFF',
        border: primary,
        text: '#111827',
        subText: '#4B5563',
        pillBg: primary,
        pillText: primaryText,
        logoBg: '#F3F4F6',
        topBar: null,
      };
    case 'luxury_dark':
      return {
        bgStart: '#0F172A',
        bgEnd: '#020617',
        border: '#D97706',
        text: '#F8FAFC',
        subText: '#CBD5E1',
        pillBg: '#B45309',
        pillText: '#FFFFFF',
        logoBg: 'rgba(255,255,255,0.12)',
        topBar: null,
      };
    case 'warm_cafe':
      return {
        bgStart: '#FAF4EC',
        bgEnd: '#F5EAD8',
        border: '#92400E',
        text: '#451A03',
        subText: '#78350F',
        pillBg: '#92400E',
        pillText: '#FFFFFF',
        logoBg: 'rgba(146,64,14,0.1)',
        topBar: null,
      };
    case 'modern_accent':
      return {
        bgStart: '#FFFFFF',
        bgEnd: '#F8FAFC',
        border: '#E5E7EB',
        text: '#111827',
        subText: '#4B5563',
        pillBg: accent,
        pillText: accentText,
        logoBg: '#F3F4F6',
        topBar: primary,
      };
    default:
      return {
        bgStart: primary,
        bgEnd: '#0F291E',
        border: accent,
        text: '#FFFFFF',
        subText: 'rgba(255,255,255,0.88)',
        pillBg: accent,
        pillText: accentText,
        logoBg: 'rgba(255,255,255,0.16)',
        topBar: null,
      };
  }
}

function drawRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, rad);
  } else {
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }
}

function loadImageSafe(src: string, timeoutMs = 5000): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    let settled = false;
    const done = (val: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => done(img);
    img.onerror = () => done(null);
    img.src = src;
  });
}

export async function renderStyledQrCanvas(params: {
  url: string;
  cfg: QRDesignConfig;
  tenant: Pick<Tenant, 'primary_color' | 'logo_url' | 'logo_emoji'>;
  size?: number;
  preloadedLogoImg?: HTMLImageElement | null;
}): Promise<HTMLCanvasElement> {
  const { cfg, tenant, size = 360 } = params;
  const safeUrl = String(params.url || '').trim() || (typeof window !== 'undefined' ? window.location.origin + '/' : '/');
  const QR = await import('qrcode');
  const qr = QR.create(safeUrl, {
    errorCorrectionLevel: cfg.centerLogo !== 'none' ? 'H' : 'M',
  });

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const darkHex = cfg.qrDarkColor || tenant.primary_color || '#1E4D3B';
  const eyeHex = cfg.qrEyeColor || darkHex;
  const bgHex = cfg.qrBgColor || '#FFFFFF';

  const count = qr.modules.size;
  const quietModules = 2;
  const cell = size / (count + quietModules * 2);
  const offset = quietModules * cell;

  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, size, size);

  const isFinderCell = (r: number, c: number) =>
    (r < 7 && c < 7) || (r < 7 && c >= count - 7) || (r >= count - 7 && c < 7);

  const clearRadius = cfg.centerLogo !== 'none' ? Math.max(3, Math.floor(count * 0.145)) : 0;
  const centerMid = (count - 1) / 2;
  const isInCenterClearZone = (r: number, c: number) =>
    clearRadius > 0 && Math.abs(r - centerMid) <= clearRadius && Math.abs(c - centerMid) <= clearRadius;

  ctx.fillStyle = darkHex;
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (isFinderCell(r, c) || isInCenterClearZone(r, c)) continue;
      if (!qr.modules.get(r, c)) continue;
      const x = offset + c * cell;
      const y = offset + r * cell;
      if (cfg.dotStyle === 'dots') {
        ctx.beginPath();
        ctx.arc(x + cell / 2, y + cell / 2, cell * 0.44, 0, Math.PI * 2);
        ctx.fill();
      } else if (cfg.dotStyle === 'rounded') {
        drawRoundRect(ctx, x + cell * 0.06, y + cell * 0.06, cell * 0.88, cell * 0.88, cell * 0.34);
        ctx.fill();
      } else if (cfg.dotStyle === 'diamond') {
        const cx = x + cell / 2;
        const cy = y + cell / 2;
        const rad = cell * 0.48;
        ctx.beginPath();
        ctx.moveTo(cx, cy - rad);
        ctx.lineTo(cx + rad, cy);
        ctx.lineTo(cx, cy + rad);
        ctx.lineTo(cx - rad, cy);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillRect(x, y, cell + 0.35, cell + 0.35);
      }
    }
  }

  const drawFinderEye = (startRow: number, startCol: number) => {
    const x = offset + startCol * cell;
    const y = offset + startRow * cell;
    const outer = 7 * cell;
    const mid = 5 * cell;
    const inner = 3 * cell;

    ctx.fillStyle = eyeHex;
    if (cfg.eyeStyle === 'circle') {
      ctx.beginPath();
      ctx.arc(x + outer / 2, y + outer / 2, outer / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = bgHex;
      ctx.beginPath();
      ctx.arc(x + outer / 2, y + outer / 2, mid / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = eyeHex;
      ctx.beginPath();
      ctx.arc(x + outer / 2, y + outer / 2, inner / 2, 0, Math.PI * 2);
      ctx.fill();
    } else if (cfg.eyeStyle === 'rounded') {
      drawRoundRect(ctx, x, y, outer, outer, cell * 1.7);
      ctx.fill();
      ctx.fillStyle = bgHex;
      drawRoundRect(ctx, x + cell, y + cell, mid, mid, cell * 1.1);
      ctx.fill();
      ctx.fillStyle = eyeHex;
      drawRoundRect(ctx, x + 2 * cell, y + 2 * cell, inner, inner, cell * 0.7);
      ctx.fill();
    } else {
      ctx.fillRect(x, y, outer, outer);
      ctx.fillStyle = bgHex;
      ctx.fillRect(x + cell, y + cell, mid, mid);
      ctx.fillStyle = eyeHex;
      ctx.fillRect(x + 2 * cell, y + 2 * cell, inner, inner);
    }
  };

  drawFinderEye(0, 0);
  drawFinderEye(0, count - 7);
  drawFinderEye(count - 7, 0);

  if (cfg.centerLogo !== 'none') {
    const badgeSize = Math.round(size * 0.22);
    const bx = (size - badgeSize) / 2;
    const by = (size - badgeSize) / 2;
    const rad = badgeSize * 0.28;

    ctx.fillStyle = bgHex;
    drawRoundRect(ctx, bx - 4, by - 4, badgeSize + 8, badgeSize + 8, rad + 3);
    ctx.fill();

    ctx.strokeStyle = eyeHex;
    ctx.lineWidth = Math.max(2, Math.round(size * 0.008));
    drawRoundRect(ctx, bx, by, badgeSize, badgeSize, rad);
    ctx.stroke();

    if (cfg.centerLogo === 'brand' && tenant.logo_url) {
      const img =
        params.preloadedLogoImg !== undefined
          ? params.preloadedLogoImg
          : await loadImageSafe(tenant.logo_url);
      if (img) {
        ctx.save();
        drawRoundRect(ctx, bx + 2, by + 2, badgeSize - 4, badgeSize - 4, Math.max(0, rad - 2));
        ctx.clip();
        ctx.drawImage(img, bx + 2, by + 2, badgeSize - 4, badgeSize - 4);
        ctx.restore();
        return canvas;
      }
    }

    const glyph =
      cfg.centerLogo === 'emoji' || cfg.centerLogo === 'scan_icon'
        ? cfg.centerIcon || '🍽️'
        : tenant.logo_emoji || '🌿';
    ctx.fillStyle = eyeHex;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `${Math.round(badgeSize * 0.56)}px sans-serif`;
    ctx.fillText(glyph, size / 2, size / 2 + 2);
  }

  return canvas;
}

export async function renderFullQrCardPngDataUrl(params: {
  url: string;
  tableLabel: string;
  cfg: QRDesignConfig;
  tenant: Tenant;
}): Promise<string> {
  const { url, tableLabel, cfg, tenant } = params;
  const pal = getQrCardPalette(cfg, tenant.primary_color, tenant.accent_color);
  const qrCanvas = await renderStyledQrCanvas({ url, cfg, tenant, size: 440 });

  const c = document.createElement('canvas');
  c.width = 720;
  c.height = 960;
  const ctx = c.getContext('2d');
  if (!ctx) return '';

  const cornerR =
    cfg.cardCorners === 'sharp'
      ? 16
      : cfg.cardCorners === 'balanced'
      ? 32
      : cfg.cardCorners === 'pill'
      ? 56
      : 48;

  const grad = ctx.createLinearGradient(0, 0, 0, c.height);
  grad.addColorStop(0, pal.bgStart);
  grad.addColorStop(1, pal.bgEnd);
  ctx.fillStyle = grad;
  drawRoundRect(ctx, 0, 0, c.width, c.height, cornerR);
  ctx.fill();

  if (pal.topBar) {
    ctx.save();
    drawRoundRect(ctx, 0, 0, c.width, c.height, cornerR);
    ctx.clip();
    ctx.fillStyle = pal.topBar;
    ctx.fillRect(0, 0, c.width, 28);
    ctx.restore();
  }

  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 12;
  drawRoundRect(ctx, 18, 18, c.width - 36, c.height - 36, Math.max(8, cornerR - 12));
  ctx.stroke();

  if (cfg.showHeaderLogo !== false) {
    const lx = c.width / 2 - 42;
    const ly = 56;
    ctx.fillStyle = pal.logoBg;
    drawRoundRect(ctx, lx, ly, 84, 84, 24);
    ctx.fill();

    const logoImg = tenant.logo_url ? await loadImageSafe(tenant.logo_url) : null;
    if (logoImg) {
      ctx.save();
      drawRoundRect(ctx, lx, ly, 84, 84, 24);
      ctx.clip();
      ctx.drawImage(logoImg, lx, ly, 84, 84);
      ctx.restore();
    } else {
      ctx.font = '44px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tenant.logo_emoji || '🌿', c.width / 2, ly + 44);
    }
  }

  ctx.fillStyle = pal.text;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.font = 'bold 38px Cairo, Arial, sans-serif';
  ctx.fillText(tenant.name_ar, c.width / 2, cfg.showHeaderLogo !== false ? 185 : 135, c.width - 80);

  if (cfg.showTableBadge !== false) {
    ctx.fillStyle = pal.pillBg;
    drawRoundRect(ctx, c.width / 2 - 155, cfg.showHeaderLogo !== false ? 210 : 165, 310, 52, 26);
    ctx.fill();
    ctx.fillStyle = pal.pillText;
    ctx.font = 'bold 25px Cairo, Arial, sans-serif';
    ctx.fillText(tableLabel, c.width / 2, cfg.showHeaderLogo !== false ? 245 : 200, 290);
  }

  const qrBoxY = 295;
  const qrBoxSize = 460;
  const qrBoxX = (c.width - qrBoxSize) / 2;
  ctx.fillStyle = cfg.qrBgColor || '#FFFFFF';
  drawRoundRect(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, cfg.cardCorners === 'sharp' ? 12 : 30);
  ctx.fill();
  ctx.strokeStyle = 'rgba(15,23,42,0.08)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.drawImage(qrCanvas, qrBoxX + 18, qrBoxY + 18, qrBoxSize - 36, qrBoxSize - 36);

  ctx.fillStyle = pal.text;
  ctx.font = 'bold 32px Cairo, Arial, sans-serif';
  ctx.fillText(cfg.headlineText || 'امسح الكود لتصفح المنيو', c.width / 2, 830, c.width - 80);
  if (cfg.sublineText) {
    ctx.fillStyle = pal.subText;
    ctx.font = 'bold 21px Cairo, Arial, sans-serif';
    ctx.fillText(cfg.sublineText, c.width / 2, 875, c.width - 80);
  }

  return c.toDataURL('image/png');
}

function escapeHtmlSafe(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeCssColor(val: string | null | undefined, fallback: string): string {
  const s = String(val || '').trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
  if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(s)) {
    return s;
  }
  return fallback;
}

export async function printAllTablesQrSheet(params: {
  tenant: Tenant;
  cfg: QRDesignConfig;
  branchId?: string | null;
  baseOrigin?: string;
  useShortLocalPaths?: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  const { tenant, cfg, branchId, baseOrigin, useShortLocalPaths } = params;
  const resolvedOrigin = (baseOrigin || window.location.origin).replace(/\/+$/, '');
  const win = window.open('', '_blank', 'width=980,height=800');
  if (!win) {
    return {
      ok: false,
      error: '⚠️ يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة ورقة جميع الطاولات',
    };
  }

  const safeTableCount = Math.max(
    1,
    Math.min(200, Math.floor(Number(tenant.table_count) || 12))
  );
  const tables = [
    ...Array.from({ length: safeTableCount }, (_, i) => String(i + 1)),
    'سفري',
  ];
  const pal = getQrCardPalette(cfg, tenant.primary_color, tenant.accent_color);
  const storeName = escapeHtmlSafe(tenant.name_ar);
  const radiusPx =
    cfg.cardCorners === 'sharp'
      ? '8px'
      : cfg.cardCorners === 'balanced'
      ? '16px'
      : '22px';

  try {
    win.document.open();
    win.document.write(
      `<!DOCTYPE html><html lang="ar" dir="rtl"><body style="font-family:Cairo,Arial,sans-serif;text-align:center;padding:48px">⏳ جارٍ تجهيز ${tables.length} بطاقة باركود للطباعة...</body></html>`
    );
    win.document.close();

    // Pre-load brand logo once across the whole sheet instead of fetching up to 201 times
    const preloadedLogoImg =
      cfg.centerLogo === 'brand' && tenant.logo_url
        ? await loadImageSafe(tenant.logo_url)
        : null;

    const branchQuery = branchId ? `&branch=${encodeURIComponent(branchId)}` : '';
    const cardsData: Array<{ label: string; dataUrl: string }> = [];
    const BATCH_SIZE = 6;
    for (let i = 0; i < tables.length; i += BATCH_SIZE) {
      if (win.closed) {
        return { ok: false, error: 'تم إغلاق نافذة الطباعة قبل اكتمال تجهيز البطاقات.' };
      }
      const batch = tables.slice(i, i + BATCH_SIZE);
      const rendered = await Promise.all(
        batch.map(async (t) => {
          const url = useShortLocalPaths
            ? `${resolvedOrigin}/t/${t === 'سفري' ? 'takeaway' : encodeURIComponent(t)}`
            : `${resolvedOrigin}/m/${encodeURIComponent(tenant.slug)}?table=${encodeURIComponent(t)}${branchQuery}`;
          const cv = await renderStyledQrCanvas({
            url,
            cfg,
            tenant,
            size: 280,
            preloadedLogoImg,
          });
          const dataUrl = cv.toDataURL('image/png');
          // Release offscreen canvas backing store immediately to prevent mobile OOM on 200-table sheets
          cv.width = 0;
          cv.height = 0;
          return {
            label: t === 'سفري' ? 'طلبات خارجية / سفري' : `طاولة رقم ${t}`,
            dataUrl,
          };
        })
      );
      cardsData.push(...rendered);
    }

    if (win.closed) {
      return { ok: false, error: 'تم إغلاق نافذة الطباعة قبل اكتمال تجهيز البطاقات.' };
    }

    const primarySafe = safeCssColor(tenant.primary_color, '#1E4D3B');
    const bgStartSafe = safeCssColor(pal.bgStart, '#1E4D3B');
    const bgEndSafe = safeCssColor(pal.bgEnd, '#0F291E');
    const borderSafe = safeCssColor(pal.border, '#D97706');
    const textSafe = safeCssColor(pal.text, '#FFFFFF');
    const subTextSafe = safeCssColor(pal.subText, 'rgba(255,255,255,0.82)');
    const pillBgSafe = safeCssColor(pal.pillBg, '#D97706');
    const pillTextSafe = safeCssColor(pal.pillText, '#FFFFFF');
    const logoBgSafe = safeCssColor(pal.logoBg, 'rgba(255,255,255,0.16)');
    const topBarSafe = safeCssColor(pal.topBar || tenant.primary_color, '#1E4D3B');
    const qrBgSafe = safeCssColor(cfg.qrBgColor, '#FFFFFF');

    const safeLogoUrl =
      tenant.logo_url && /^(https?:\/\/|data:image\/)/i.test(tenant.logo_url.trim())
        ? tenant.logo_url.trim()
        : '';
    const logoHtml =
      cfg.showHeaderLogo !== false
        ? safeLogoUrl
          ? `<div class="logo-box"><img src="${escapeHtmlSafe(safeLogoUrl)}" alt="logo" /></div>`
          : `<div class="logo-box">${escapeHtmlSafe(tenant.logo_emoji || '🌿')}</div>`
        : '';

    const cardsHtml = cardsData
      .map(
        (c) => `
      <div class="card">
        ${pal.topBar ? '<div class="top-bar"></div>' : ''}
        ${logoHtml}
        <div class="store">${storeName}</div>
        ${cfg.showTableBadge !== false ? `<div class="pill">${escapeHtmlSafe(c.label)}</div>` : ''}
        <div class="qr-wrap"><img src="${c.dataUrl}" alt="QR" /></div>
        <div class="foot">${escapeHtmlSafe(cfg.headlineText || 'امسح الكود لتصفح المنيو')}</div>
        ${cfg.sublineText ? `<div class="subfoot">${escapeHtmlSafe(cfg.sublineText)}</div>` : ''}
      </div>
    `
      )
      .join('');

    win.document.open();
    win.document.write(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8" />
    <title>بطاقات باركود الطاولات — ${storeName}</title>
    <style>
      * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      body { font-family: 'Cairo', Tahoma, Arial, sans-serif; margin: 14px; background: #fff; color: #111; }
      .toolbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; padding-bottom: 10px; border-bottom: 1px solid #ddd; }
      .toolbar button { background: ${primarySafe}; color: #fff; border: 0; padding: 8px 18px; border-radius: 10px; font-weight: bold; cursor: pointer; font-family: inherit; }
      .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
      .card { position: relative; overflow: hidden; background: linear-gradient(180deg, ${bgStartSafe}, ${bgEndSafe}); border: 3px solid ${borderSafe}; border-radius: ${radiusPx}; padding: 14px 10px; text-align: center; break-inside: avoid; color: ${textSafe}; }
      .top-bar { position: absolute; top: 0; left: 0; right: 0; height: 8px; background: ${topBarSafe}; }
      .logo-box { width: 34px; height: 34px; border-radius: 10px; background: ${logoBgSafe}; margin: 0 auto 6px; display: flex; align-items: center; justify-content: center; font-size: 18px; overflow: hidden; }
      .logo-box img { width: 100%; height: 100%; object-fit: cover; }
      .store { font-weight: 800; font-size: 13px; color: ${textSafe}; margin-bottom: 5px; }
      .pill { display: inline-block; background: ${pillBgSafe}; color: ${pillTextSafe}; font-weight: 800; font-size: 11px; padding: 2px 11px; border-radius: 999px; margin-bottom: 8px; }
      .qr-wrap { background: ${qrBgSafe}; padding: 6px; border-radius: 12px; display: inline-block; border: 1px solid rgba(0,0,0,0.08); }
      .qr-wrap img { width: 132px; height: 132px; display: block; }
      .foot { font-size: 11px; font-weight: 800; color: ${textSafe}; margin-top: 7px; }
      .subfoot { font-size: 9px; font-weight: 700; color: ${subTextSafe}; margin-top: 2px; }
      @media print { .toolbar { display: none; } body { margin: 6mm; } }
    </style>
  </head><body>
    <div class="toolbar">
      <strong>بطاقات منيو QR لجميع الطاولات (${tables.length}) — ${storeName}</strong>
      <button id="nuzum-print-qr-sheet-btn" type="button">🖨️ طباعة الورقة الآن</button>
    </div>
    <div class="grid">${cardsHtml}</div>
  </body></html>`);
    win.document.close();
    win.document
      .getElementById('nuzum-print-qr-sheet-btn')
      ?.addEventListener('click', () => win.print());
    return { ok: true };
  } catch (err) {
    try {
      if (!win.closed) win.close();
    } catch {
      // Ignore popup close error
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'تعذر تجهيز بطاقات الطاولات للطباعة',
    };
  }
}
