import { useEffect, useState } from 'react';

const CHECK_EVERY_MS = 60 * 60 * 1000;

/**
 * True once a newer version is ready and this screen still runs the old one.
 * A cashier screen can stay open for weeks, so it asks for updates every hour. When the update lands
 * right after opening, before anyone touched the screen, it is applied without asking.
 */
export function useAppUpdate(): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const sw = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
    if (!sw) return;
    // The very first visit also gets a controller, but that is not an update
    let controlled = Boolean(sw.controller);
    const onChange = () => {
      const isUpdate = controlled;
      controlled = true;
      if (!isUpdate) return;
      if (navigator.userActivation && !navigator.userActivation.hasBeenActive) window.location.reload();
      else setReady(true);
    };
    const check = () => {
      if (!navigator.onLine) return;
      void sw
        .getRegistration()
        .then((r) => r?.update())
        .catch(() => undefined);
    };
    sw.addEventListener('controllerchange', onChange);
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    return () => {
      sw.removeEventListener('controllerchange', onChange);
      window.clearInterval(timer);
    };
  }, []);

  return ready;
}
