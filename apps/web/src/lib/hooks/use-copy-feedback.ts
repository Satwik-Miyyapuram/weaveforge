"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Holds a transient string key for `durationMs`, clearing any prior timer on
 * re-trigger and cancelling on unmount so unmounted components never call setState.
 */
export function useTransientFlag(durationMs = 1500) {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clear = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setActiveKey(null);
  }, []);

  const trigger = useCallback(
    (key: string) => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      setActiveKey(key);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setActiveKey((current) => (current === key ? null : current));
      }, durationMs);
    },
    [durationMs],
  );

  useEffect(() => clear, [clear]);

  return { activeKey, trigger, clear } as const;
}

/**
 * Clipboard copy with transient "Copied" feedback and automatic unmount cleanup.
 */
export function useCopyFeedback(durationMs = 1200) {
  const { activeKey: copiedKey, trigger, clear } = useTransientFlag(durationMs);

  const copy = useCallback(
    async (key: string, value: string, onError?: (err: unknown) => void): Promise<boolean> => {
      try {
        await navigator.clipboard.writeText(value);
        trigger(key);
        return true;
      } catch (err) {
        onError?.(err);
        return false;
      }
    },
    [trigger],
  );

  return { copiedKey, copy, clear } as const;
}
