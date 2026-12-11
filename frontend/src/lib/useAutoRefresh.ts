'use client';

import { useEffect, useRef } from 'react';

/**
 * Re-run `refresh` periodically while the tab is visible, and as soon as the
 * person comes back to it, so a teammate's changes show up without a reload.
 * Pass `paused` while a drag or edit is in progress so data does not shift
 * under the pointer.
 */
const WORK_CHANGED_EVENT = 'zyraa:work-changed';

/**
 * Tell every open list, board and backlog to reload now, for changes made
 * outside them (an Undo in a toast, a restore from the recycle bin).
 */
export function announceWorkChanged(): void {
  window.dispatchEvent(new Event(WORK_CHANGED_EVENT));
}

export function useAutoRefresh(refresh: () => void, intervalMs = 30000, paused = false) {
  const latest = useRef(refresh);
  latest.current = refresh;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    const run = () => {
      if (!pausedRef.current && document.visibilityState === 'visible') latest.current();
    };
    const timer = window.setInterval(run, intervalMs);
    const onVisible = () => {
      if (document.visibilityState === 'visible') run();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', run);
    window.addEventListener(WORK_CHANGED_EVENT, run);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', run);
      window.removeEventListener(WORK_CHANGED_EVENT, run);
    };
  }, [intervalMs]);
}
