import { getSupabaseClient } from './supabaseClient';
import { shouldSkipOutboxForTenant } from '../db/dexie';
import { generateUuidV4 } from './crypto';

export type ImageUploadKind = 'product' | 'logo' | 'cover';

const IMAGE_CONSTRAINTS: Record<
  ImageUploadKind,
  { maxWidth: number; maxHeight: number; maxBytes: number }
> = {
  product: { maxWidth: 400, maxHeight: 400, maxBytes: 60 * 1024 },
  logo: { maxWidth: 256, maxHeight: 256, maxBytes: 45 * 1024 },
  cover: { maxWidth: 960, maxHeight: 640, maxBytes: 60 * 1024 },
};

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('تعذر قراءة ملف الصورة'));
    };
    img.src = objectUrl;
  });
}

function canvasToEncodedBlob(
  canvas: HTMLCanvasElement,
  mimeType: 'image/webp' | 'image/jpeg',
  quality: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('فشل ضغط الصورة'));
          return;
        }
        resolve(blob);
      },
      mimeType,
      quality
    );
  });
}

async function encodeCanvasWithFallback(
  canvas: HTMLCanvasElement,
  quality: number
): Promise<{ blob: Blob; mimeType: 'image/webp' | 'image/jpeg' }> {
  const webpBlob = await canvasToEncodedBlob(canvas, 'image/webp', quality);
  if (webpBlob.type === 'image/webp') {
    return { blob: webpBlob, mimeType: 'image/webp' };
  }
  // Older Safari / iOS WebViews fall back to PNG when WebP is unsupported; composite opaque white
  // behind alpha pixels before JPEG encoding so transparent PNG logos never render on solid black.
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }
  const jpegBlob = await canvasToEncodedBlob(canvas, 'image/jpeg', quality);
  return { blob: jpegBlob, mimeType: 'image/jpeg' };
}

/**
 * Compresses any uploaded image locally via Canvas to WebP (or JPEG fallback) under strict dimension & byte limits.
 * Never persists huge unoptimized images inside database tables.
 */
export async function compressImageToWebp(
  file: File,
  kind: ImageUploadKind
): Promise<{ blob: Blob; width: number; height: number; byteSize: number; contentType: string; ext: string }> {
  const { maxWidth, maxHeight, maxBytes } = IMAGE_CONSTRAINTS[kind];
  const img = await loadImageFromFile(file);
  if (!img.naturalWidth || !img.naturalHeight) {
    throw new Error('ملف الصورة غير صالح أو أبعاده فارغة');
  }

  const scale = Math.min(1, maxWidth / img.naturalWidth, maxHeight / img.naturalHeight);
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  try {
    ctx.drawImage(img, 0, 0, width, height);

    let quality = 0.82;
    const first = await encodeCanvasWithFallback(canvas, quality);
    const mimeType = first.mimeType;
    let bestBlob = first.blob;
    let bestWidth = width;
    let bestHeight = height;

    while (bestBlob.size > maxBytes && quality > 0.32) {
      quality = Math.max(0.28, quality - 0.1);
      const nextBlob = await canvasToEncodedBlob(canvas, mimeType, quality);
      if (nextBlob.size < bestBlob.size) {
        bestBlob = nextBlob;
      }
    }

    // If still above budget on complex cover/product photo, step down resolution and re-compress
    if (bestBlob.size > maxBytes && width > 240) {
      const smallerCanvas = document.createElement('canvas');
      smallerCanvas.width = Math.max(1, Math.round(width * 0.78));
      smallerCanvas.height = Math.max(1, Math.round(height * 0.78));
      const sCtx = smallerCanvas.getContext('2d');
      if (sCtx) {
        try {
          sCtx.drawImage(canvas, 0, 0, smallerCanvas.width, smallerCanvas.height);
          let smallQ = 0.72;
          let smallBlob = await canvasToEncodedBlob(smallerCanvas, mimeType, smallQ);
          while (smallBlob.size > maxBytes && smallQ > 0.35) {
            smallQ = Math.max(0.32, smallQ - 0.12);
            const candidate = await canvasToEncodedBlob(smallerCanvas, mimeType, smallQ);
            if (candidate.size < smallBlob.size) smallBlob = candidate;
          }
          if (smallBlob.size < bestBlob.size) {
            bestBlob = smallBlob;
            bestWidth = smallerCanvas.width;
            bestHeight = smallerCanvas.height;
          }
        } finally {
          smallerCanvas.width = 0;
          smallerCanvas.height = 0;
        }
      }
    }

    const contentType = bestBlob.type || mimeType;
    const ext = contentType === 'image/jpeg' ? 'jpg' : 'webp';
    return {
      blob: bestBlob,
      width: bestWidth,
      height: bestHeight,
      byteSize: bestBlob.size,
      contentType,
      ext,
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('تعذر تحويل الصورة المضغوطة'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Compresses image locally to WebP/JPEG (< 60KB) and uploads directly to Supabase Storage (`tenant-assets`).
 * Falls back to bounded Data URL only in pure offline/local mode so dead `blob:` URLs are never persisted.
 */
export async function uploadTenantAssetImage(
  file: File,
  tenantId: string,
  kind: ImageUploadKind
): Promise<{ url: string; byteSize: number; uploadedToCloud: boolean }> {
  const compressed = await compressImageToWebp(file, kind);
  const client = getSupabaseClient();

  if (
    !client ||
    shouldSkipOutboxForTenant(tenantId) ||
    (typeof navigator !== 'undefined' && !navigator.onLine)
  ) {
    const safeDataUrl = await blobToDataUrl(compressed.blob);
    return {
      url: safeDataUrl,
      byteSize: compressed.byteSize,
      uploadedToCloud: false,
    };
  }

  const { data: sessionData } = await client.auth.getSession();
  if (!sessionData.session) {
    const safeDataUrl = await blobToDataUrl(compressed.blob);
    return {
      url: safeDataUrl,
      byteSize: compressed.byteSize,
      uploadedToCloud: false,
    };
  }

  const filePath = `${tenantId}/${kind}/${generateUuidV4()}.${compressed.ext}`;
  const { error } = await client.storage.from('tenant-assets').upload(filePath, compressed.blob, {
    contentType: compressed.contentType,
    upsert: true,
    cacheControl: '2592000',
  });

  if (error) {
    throw new Error(`فشل رفع الصورة السحابي: ${error.message}`);
  }

  const { data } = client.storage.from('tenant-assets').getPublicUrl(filePath);
  return {
    url: data.publicUrl,
    byteSize: compressed.byteSize,
    uploadedToCloud: true,
  };
}

/**
 * Converts an offline-persisted `data:image/...;base64,...` URL into a Blob and uploads it
 * to Supabase Storage (`tenant-assets`) once connectivity returns so Base64 strings never bloat Postgres.
 * Returns null cleanly if offline/unauthenticated/failed so callers can fall back gracefully.
 */
export async function uploadDataUrlToSupabaseStorage(
  dataUrl: string,
  tenantId: string,
  kind: ImageUploadKind
): Promise<string | null> {
  if (!dataUrl || !tenantId || !dataUrl.startsWith('data:image/') || shouldSkipOutboxForTenant(tenantId)) {
    return null;
  }
  const match = /^data:(image\/(?:webp|jpeg|jpg|png));base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl.trim());
  if (!match) return null;

  const client = getSupabaseClient();
  if (!client || (typeof navigator !== 'undefined' && !navigator.onLine)) return null;

  try {
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData.session) return null;

    const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
    const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/jpeg' ? 'jpg' : 'webp';
    const binaryStr = atob(match[2]);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i += 1) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mimeType });
    const filePath = `${tenantId}/${kind}/${generateUuidV4()}.${ext}`;
    const { error } = await client.storage.from('tenant-assets').upload(filePath, blob, {
      contentType: mimeType,
      upsert: true,
      cacheControl: '2592000',
    });
    if (error) return null;
    const { data } = client.storage.from('tenant-assets').getPublicUrl(filePath);
    return data.publicUrl || null;
  } catch {
    return null;
  }
}

/**
 * Best-effort cleanup of replaced or removed tenant asset images from Supabase Storage (`tenant-assets`)
 * so old product/logo/cover files do not leak storage quota indefinitely.
 */
export async function deleteTenantAssetImage(
  publicUrl: string | null | undefined,
  tenantId: string
): Promise<void> {
  if (!publicUrl || !tenantId || shouldSkipOutboxForTenant(tenantId)) return;
  const marker = `/storage/v1/object/public/tenant-assets/`;
  const idx = publicUrl.indexOf(marker);
  if (idx === -1) return;
  const rawPath = decodeURIComponent(publicUrl.slice(idx + marker.length).split('?')[0] || '');
  if (!rawPath.startsWith(`${tenantId}/`)) return;

  const client = getSupabaseClient();
  if (!client || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
  try {
    await client.storage.from('tenant-assets').remove([rawPath]);
  } catch {
    // Non-blocking storage cleanup
  }
}
