/**
 * Live Digital Weight Scale Service (Web Serial API)
 * Reads continuous or on-demand RS-232 / USB-Serial weight frames from retail scales
 * (Mettler Toledo, Bizerba, CAS, Digi, Rongta, generic POS scales).
 */
function toAsciiNumerals(raw: string): string {
  return String(raw || '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export interface ScaleReading {
  weightKg: number;
  stable: boolean;
  unit: 'kg' | 'g';
  raw: string;
  timestamp: number;
}

interface SerialPortReadableLike {
  readable: ReadableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close?(): Promise<void>;
}

interface NavigatorWithSerial {
  serial?: {
    requestPort(): Promise<SerialPortReadableLike>;
  };
}

const scaleRuntime: {
  port: SerialPortReadableLike | null;
  reader: ReadableStreamDefaultReader<Uint8Array> | null;
  running: boolean;
  label: string;
  lastReading: ScaleReading | null;
} = {
  port: null,
  reader: null,
  running: false,
  label: '',
  lastReading: null,
};

export function isDigitalScaleWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

export function getConnectedScaleLabel(): string {
  return scaleRuntime.label;
}

export function getLastScaleReading(): ScaleReading | null {
  return scaleRuntime.lastReading;
}

/**
 * Parses common retail digital scale serial frames into normalized kilograms (`weightKg`).
 * Examples:
 * - CAS / Rongta / Digi: `ST,GS,+  1.250kg` or `US,NT,+  0.500 kg`
 * - Mettler Toledo: `S S     1.425 kg` or `S D     0.850 kg`
 * - Grams mode: `ST,GS,  750 g` or `W:1250g`
 * - Simple numeric stream: `+001.350`
 */
export function parseScaleSerialLine(rawLine: string): ScaleReading | null {
  const line = toAsciiNumerals(String(rawLine || '')).trim();
  if (!line) return null;

  const isUnstable = /\b(US|D|UNSTABLE)\b/i.test(line);
  const isStable = /\b(ST|S\s+S|STABLE)\b/i.test(line) || !isUnstable;

  // Match signed/unsigned decimal or integer value with optional kg/g unit
  const match = /([+-]?\s*\d+(?:\.\d+)?)\s*(kg|k|g|gm|lb)?\b/i.exec(line);
  if (!match) return null;

  const numStr = match[1].replace(/\s+/g, '');
  const numericVal = Number(numStr);
  if (!Number.isFinite(numericVal) || numericVal < 0) return null;

  const unitToken = (match[2] || '').toLowerCase();
  let weightKg = numericVal;
  let unit: 'kg' | 'g' = 'kg';

  if (unitToken === 'g' || unitToken === 'gm') {
    unit = 'g';
    weightKg = Number((numericVal / 1000).toFixed(3));
  } else if (unitToken === 'lb') {
    weightKg = Number((numericVal * 0.45359237).toFixed(3));
  } else {
    weightKg = Number(numericVal.toFixed(3));
  }

  return {
    weightKg,
    stable: isStable,
    unit,
    raw: line,
    timestamp: Date.now(),
  };
}

export async function disconnectDigitalScale(): Promise<void> {
  scaleRuntime.running = false;
  try {
    await scaleRuntime.reader?.cancel();
  } catch {
    // Ignore cancel errors
  }
  try {
    scaleRuntime.reader?.releaseLock();
  } catch {
    // Ignore release errors
  }
  scaleRuntime.reader = null;
  try {
    await scaleRuntime.port?.close?.();
  } catch {
    // Ignore close errors
  }
  scaleRuntime.port = null;
  scaleRuntime.label = '';
}

export async function connectDigitalScale(options: {
  baudRate?: number;
  onReading: (reading: ScaleReading) => void;
  onDisconnect?: (reason?: string) => void;
}): Promise<{ ok: boolean; label?: string; error?: string }> {
  const nav = (typeof navigator !== 'undefined' ? navigator : {}) as NavigatorWithSerial;
  if (!nav.serial) {
    return {
      ok: false,
      error: 'المتصفح لا يدعم Web Serial للميزان المباشر — استخدم Chrome/Edge أو امسح باركود الميزان (EAN-13) بالكاميرا.',
    };
  }

  await disconnectDigitalScale();
  const baudRate = options.baudRate || 9600;

  try {
    const port = await nav.serial.requestPort();
    await port.open({ baudRate });
    if (!port.readable) {
      await port.close?.();
      return { ok: false, error: 'تعذر فتح قناة القراءة من منفذ الميزان.' };
    }

    scaleRuntime.port = port;
    scaleRuntime.running = true;
    scaleRuntime.label = `ميزان رقمي (${baudRate})`;
    const reader = port.readable.getReader();
    scaleRuntime.reader = reader;

    // Background non-blocking stream reader
    const decoder = new TextDecoder();
    let buffer = '';
    void (async () => {
      try {
        while (scaleRuntime.running) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value) continue;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/[\r\n]+/);
          buffer = lines.pop() ?? '';
          for (const ln of lines) {
            const parsed = parseScaleSerialLine(ln);
            if (parsed) {
              scaleRuntime.lastReading = parsed;
              options.onReading(parsed);
            }
          }
        }
      } catch (err) {
        if (scaleRuntime.running) {
          options.onDisconnect?.(err instanceof Error ? err.message : 'انقطع اتصال الميزان');
        }
      } finally {
        scaleRuntime.running = false;
        scaleRuntime.label = '';
        try {
          reader.releaseLock();
        } catch {
          // Ignore
        }
      }
    })();

    return { ok: true, label: scaleRuntime.label };
  } catch {
    return { ok: false, error: 'تم إلغاء اختيار منفذ الميزان أو المنفذ مشغول حالياً.' };
  }
}
