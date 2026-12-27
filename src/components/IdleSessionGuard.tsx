'use client';

import React, { useEffect, useRef, useState } from "react";
import { ShieldAlert, Clock } from "lucide-react";

interface IdleSessionGuardProps {
  /** Idle duration in minutes before automatic logout */
  timeoutMinutes: number;
  /** Seconds before timeout to display a warning banner */
  warningSeconds?: number;
  /** Secret login path to redirect to on logout */
  redirectPath: string;
  /** Storage key namespace so roles don't collide */
  storageKey?: string;
}

export function IdleSessionGuard({
  timeoutMinutes,
  warningSeconds = 60,
  redirectPath,
  storageKey = "seoralink_last_activity",
}: IdleSessionGuardProps) {
  const timeoutMs = timeoutMinutes * 60 * 1000;
  const warningMs = warningSeconds * 1000;

  const lastActivityRef = useRef<number>(Date.now());
  const loggingOutRef = useRef<boolean>(false);
  const lastWriteRef = useRef<number>(0);

  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  const performLogout = async () => {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    try {
      await fetch(`/api/auth/logout?redirect=${encodeURIComponent(redirectPath)}`, {
        method: "POST",
        headers: { Accept: "application/json" },
      });
    } catch {
      // Proceed to redirect even if network request fails
    } finally {
      window.location.href = redirectPath;
    }
  };

  const resetActivity = () => {
    const now = Date.now();
    lastActivityRef.current = now;
    if (secondsLeft !== null) {
      setSecondsLeft(null);
    }
    // Throttle localStorage writes to once every 5s
    if (now - lastWriteRef.current > 5000) {
      lastWriteRef.current = now;
      try {
        localStorage.setItem(storageKey, String(now));
      } catch {}
    }
  };

  useEffect(() => {
    const now = Date.now();
    lastActivityRef.current = now;
    try {
      localStorage.setItem(storageKey, String(now));
    } catch {}

    const events: Array<keyof WindowEventMap> = [
      "mousemove",
      "mousedown",
      "keydown",
      "scroll",
      "touchstart",
      "click",
    ];

    const onActivity = () => resetActivity();
    const onStorage = (e: StorageEvent) => {
      if (e.key === storageKey && e.newValue) {
        const ts = Number(e.newValue);
        if (!Number.isNaN(ts) && ts > lastActivityRef.current) {
          lastActivityRef.current = ts;
          setSecondsLeft(null);
        }
      }
    };

    events.forEach((ev) => window.addEventListener(ev, onActivity, { passive: true }));
    window.addEventListener("storage", onStorage);

    const interval = window.setInterval(() => {
      const idleFor = Date.now() - lastActivityRef.current;
      const remaining = timeoutMs - idleFor;

      if (remaining <= 0) {
        window.clearInterval(interval);
        void performLogout();
        return;
      }

      if (remaining <= warningMs) {
        setSecondsLeft(Math.max(1, Math.ceil(remaining / 1000)));
      } else {
        setSecondsLeft(null);
      }
    }, 1000);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, onActivity));
      window.removeEventListener("storage", onStorage);
      window.clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeoutMs, warningMs, redirectPath, storageKey]);

  if (secondsLeft === null) return null;

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[100] w-[92vw] max-w-md rounded-2xl border border-amber-500/60 bg-slate-950/95 text-slate-100 px-4 py-3 shadow-2xl backdrop-blur-xl flex items-center justify-between gap-3">
      <div className="flex items-center gap-2.5 text-xs">
        <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 animate-pulse" />
        <div>
          <div className="font-bold text-amber-300 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5" /> Auto-Logout in {secondsLeft}s
          </div>
          <p className="text-[11px] text-slate-400">
            Session inactive. Move mouse or tap to stay signed in.
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={resetActivity}
        className="shrink-0 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-black text-xs font-bold transition cursor-pointer"
      >
        Stay Signed In
      </button>
    </div>
  );
}
