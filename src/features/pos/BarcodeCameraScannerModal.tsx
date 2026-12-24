import { useEffect, useId, useRef, useState } from 'react';
import { Modal } from '../../components/ui';

/** Turns the camera off. The library throws at once, outside its promise, when it is not running */
async function releaseCamera(scanner: { stop: () => Promise<void>; clear: () => void }): Promise<void> {
  try {
    await scanner.stop();
    scanner.clear();
  } catch {
    // Already off
  }
}

interface BarcodeCameraScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
}

/**
 * Camera-based Barcode & QR Scanner Modal powered by `html5-qrcode` (lazy-loaded).
 * Supports standard product barcodes (EAN-13 / Code128 / UPC), variable-weight
 * sweets/bakery scale EAN-13 labels (prefixes 20-29), and customer QR coupons.
 */
export function BarcodeCameraScannerModal({
  open,
  onClose,
  onDetected,
}: BarcodeCameraScannerModalProps) {
  const scannerDomId = useId().replace(/:/g, '_');
  const containerId = `halawa_cam_scan_${scannerDomId}`;
  const lastCodeRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const [status, setStatus] = useState<'starting' | 'active' | 'error'>('starting');
  const [errorMsg, setErrorMsg] = useState('');
  const [manualCode, setManualCode] = useState('');
  const [continuousMode, setContinuousMode] = useState(false);
  const [lastScanned, setLastScanned] = useState('');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let turnOff: (() => void) | null = null;
    setStatus('starting');
    setErrorMsg('');
    setLastScanned('');

    const startScanner = async () => {
      try {
        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
          throw new Error('المتصفح أو الجهاز لا يدعم تشغيل الكاميرا مباشرة عبر HTTPS.');
        }
        const { Html5Qrcode } = await import('html5-qrcode');
        if (cancelled) return;
        const scanner = new Html5Qrcode(containerId, { verbose: false });

        await scanner.start(
          { facingMode: 'environment' },
          {
            fps: 12,
            qrbox: { width: 250, height: 150 },
            aspectRatio: 1.5,
          },
          (decodedText) => {
            const clean = decodedText.trim();
            if (!clean) return;
            const now = Date.now();
            if (lastCodeRef.current.code === clean && now - lastCodeRef.current.at < 1400) {
              return;
            }
            lastCodeRef.current = { code: clean, at: now };
            setLastScanned(clean);
            onDetected(clean);
            if (!continuousMode) {
              onClose();
            }
          },
          () => {
            // Ignore per-frame decode misses
          }
        );

        turnOff = () => void releaseCamera(scanner);
        // Closed while the camera was still opening
        if (cancelled) turnOff();
        else setStatus('active');
      } catch (err) {
        if (!cancelled) {
          setStatus('error');
          setErrorMsg(
            err instanceof Error && err.message
              ? err.message
              : 'تعذر تشغيل الكاميرا — تأكد من منح صلاحية الكاميرا للمتصفح أو أدخل الباركود يدوياً أدناه.'
          );
        }
      }
    };

    const t = window.setTimeout(() => void startScanner(), 120);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
      turnOff?.();
    };
  }, [open, containerId, continuousMode, onDetected, onClose]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = manualCode.trim();
    if (!clean) return;
    onDetected(clean);
    setManualCode('');
    if (!continuousMode) {
      onClose();
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="📷 مسح الباركود بالكاميرا (منتجات + باركود الميزان)"
      subtitle="يدعم EAN-13 القياسي وباركود الميزان بالوزن/السعر (20-29) وCode128 وQR"
      maxWidthClass="max-w-md"
    >
      <div className="space-y-3.5 text-xs">
        <div className="relative rounded-2xl overflow-hidden bg-gray-950 border border-gray-800 min-h-[220px] flex items-center justify-center">
          <div id={containerId} className="w-full" />
          {status === 'starting' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gray-950/85 text-white p-4 text-center">
              <span className="text-2xl animate-pulse">📷</span>
              <p className="font-bold">جاري تشغيل الكاميرا الخلفية...</p>
            </div>
          )}
          {status === 'error' && (
            <div className="p-4 text-center text-amber-200 space-y-2">
              <p className="text-xl">⚠️</p>
              <p className="font-bold leading-relaxed">{errorMsg}</p>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 bg-stoneBg rounded-xl px-3 py-2 border border-gray-200">
          <label className="flex items-center gap-2 cursor-pointer font-bold text-gray-700">
            <input name="barcode_camera_scanner_modal_checkbox_1"
              type="checkbox"
              checked={continuousMode}
              onChange={(e) => setContinuousMode(e.target.checked)}
              className="w-4 h-4 accent-forest rounded"
            />
            <span>مسح متواصل (إبقاء الكاميرا مفتوحة لعدة أصناف)</span>
          </label>
          {lastScanned && (
            <span className="font-mono text-[11px] font-extrabold text-forest bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-lg" dir="ltr">
              ✓ {lastScanned}
            </span>
          )}
        </div>

        <form onSubmit={handleManualSubmit} className="space-y-1.5">
          <label htmlFor={`${containerId}_manual`} className="block font-bold text-gray-700">
            أو أدخل الباركود / ملصق الميزان (13 رقم) يدوياً:
          </label>
          <div className="flex gap-2">
            <input
              id={`${containerId}_manual`}
              type="text"
              dir="ltr"
              inputMode="numeric"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="done"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              placeholder="مثال باركود ميزان: 2100101012508"
              className="flex-1 h-11 px-3 bg-stoneBg border border-gray-300 rounded-xl font-mono text-sm font-bold focus:outline-none focus:border-forest"
            />
            <button type="submit" className="btn btn-primary btn-md shrink-0">
              إضافة
            </button>
          </div>
        </form>

        <div className="rounded-xl bg-amber-50 border border-amber-200 p-2.5 text-[11px] text-amber-950 leading-relaxed">
          <strong>💡 طريقة باركود الميزان للحلويات:</strong> ضع رقم الـ PLU (مثلاً <code dir="ltr">101</code> أو <code dir="ltr">00101</code>) في خانة «الباركود» للصنف؛ وعند مسح ملصق الميزان (<code dir="ltr">21 00101 01250 X</code>) سيضيف الكاشير تلقائياً <strong>1.250 كجم</strong> بسعر الكيلو!
        </div>
      </div>
    </Modal>
  );
}
