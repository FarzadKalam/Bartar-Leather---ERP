import { useEffect } from 'react';

// A sender can confirm on another device while the receiver keeps the list open.
// Schedule the next read after the last one finishes, even on a slow connection.
export function useWorkerInboxRefresh(enabled: boolean, refresh: () => Promise<void>) {
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let reading = false;
    let lastWake = 0;
    let timer: number | undefined;
    const visible = () => document.visibilityState === 'visible' && navigator.onLine;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!stopped && visible()) timer = window.setTimeout(read, 45_000);
    };
    async function read() {
      if (stopped || reading || !visible()) return;
      reading = true;
      window.clearTimeout(timer);
      try {
        await refresh();
      } finally {
        reading = false;
        schedule();
      }
    }
    const wake = () => {
      if (!visible()) {
        window.clearTimeout(timer);
        lastWake = 0;
        return;
      }
      // Mobile browsers can deliver pageshow, visibilitychange and focus together.
      const now = Date.now();
      if (now - lastWake < 1500) return;
      lastWake = now;
      void read();
    };
    schedule();
    document.addEventListener('visibilitychange', wake);
    const events = ['focus', 'pageshow', 'online', 'offline'] as const;
    events.forEach(event => window.addEventListener(event, wake));
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      events.forEach(event => window.removeEventListener(event, wake));
    };
  }, [enabled, refresh]);
}
