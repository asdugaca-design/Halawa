/**
 * Lightweight Web Audio synthesizer for POS QR alerts & KDS pager chimes (0 external audio files).
 * Uses a shared singleton AudioContext with deduplicated resume handling so autoplay-blocked
 * screens never queue an overlapping audio blast on first unlock.
 */
let sharedAudioCtx: AudioContext | null = null;
let resumePending = false;

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

export function unlockPagerAudio(): boolean {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      resumePending = false;
      void ctx
        .resume()
        .then(() => {
          resumePending = false;
        })
        .catch(() => {
          resumePending = false;
        });
    }
    return ctx.state === 'running';
  } catch {
    return false;
  }
}

export function playPagerChime(enabled = true): void {
  if (!enabled || typeof window === 'undefined') return;
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;

    const triggerTone = () => {
      if (ctx.state !== 'running') return;
      const now = ctx.currentTime;
      const notes = [880, 1174.66];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);
        gain.gain.setValueAtTime(0.08, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.24);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.onended = () => {
          try {
            osc.disconnect();
            gain.disconnect();
          } catch {
            // Ignore already-disconnected nodes
          }
        };
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.26);
      });
    };

    if (ctx.state === 'suspended') {
      // Avoid stacking multiple pending resume() callbacks that would all fire simultaneously later
      if (resumePending) return;
      resumePending = true;
      const queuedAt = Date.now();
      const safetyReset = window.setTimeout(() => {
        resumePending = false;
      }, 2000);
      void ctx
        .resume()
        .then(() => {
          window.clearTimeout(safetyReset);
          resumePending = false;
          if (Date.now() - queuedAt <= 1500) {
            triggerTone();
          }
        })
        .catch(() => {
          window.clearTimeout(safetyReset);
          resumePending = false;
        });
    } else if (ctx.state === 'running') {
      triggerTone();
    }
  } catch {
    // Ignore autoplay-blocked audio context
  }
}
