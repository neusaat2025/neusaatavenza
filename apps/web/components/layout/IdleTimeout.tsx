"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/apiClient";
import { logout as logoutApi } from "@/lib/api";
import { useAuthStore } from "@/stores/authStore";
import { useToast } from "@/components/ui/Toast";

const ACTIVITY_EVENTS = ["mousedown", "keydown", "scroll", "touchstart", "pointerdown"] as const;
// Warn the user this many ms before the idle session is force-ended.
const WARN_BEFORE_MS = 60_000;

/**
 * Watches for user inactivity and signs the session out after the tenant's
 * configured idle timeout (super-admin → Settings → Security). A timeout of 0
 * disables the behaviour. Mounted once inside the authenticated app shell.
 */
export function IdleTimeout() {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const clearAuth = useAuthStore((s) => s.clear);
  const { toast } = useToast();

  const logoutTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const warnTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { data } = useQuery({
    queryKey: ["session-config"],
    queryFn: () => api<{ sessionTimeoutMinutes: number }>("/users/session-config"),
    enabled: !!user,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });

  const timeoutMs = (data?.sessionTimeoutMinutes ?? 0) * 60_000;

  useEffect(() => {
    if (!user || timeoutMs <= 0) return;

    function clearTimers() {
      if (logoutTimer.current) clearTimeout(logoutTimer.current);
      if (warnTimer.current) clearTimeout(warnTimer.current);
    }

    async function endSession() {
      clearTimers();
      try {
        await logoutApi();
      } catch {
        // Clear locally regardless of API result.
      }
      clearAuth();
      router.replace("/login?reason=timeout");
    }

    function schedule() {
      clearTimers();
      const warnAt = Math.max(timeoutMs - WARN_BEFORE_MS, 0);
      if (warnAt > 0) {
        warnTimer.current = setTimeout(() => {
          toast({
            tone: "warning",
            title: "You'll be signed out soon",
            description: "You've been inactive. Move the mouse or press a key to stay signed in.",
            duration: WARN_BEFORE_MS,
          });
        }, warnAt);
      }
      logoutTimer.current = setTimeout(() => void endSession(), timeoutMs);
    }

    // Debounce activity resets so high-frequency events stay cheap.
    let raf = 0;
    function onActivity() {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        schedule();
      });
    }

    schedule();
    for (const evt of ACTIVITY_EVENTS) {
      window.addEventListener(evt, onActivity, { passive: true });
    }

    return () => {
      clearTimers();
      if (raf) window.cancelAnimationFrame(raf);
      for (const evt of ACTIVITY_EVENTS) window.removeEventListener(evt, onActivity);
    };
  }, [user, timeoutMs, clearAuth, router, toast]);

  return null;
}
