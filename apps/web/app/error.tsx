"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RotateCcw, Home } from "lucide-react";
import { Button } from "@/components/ui/Button";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Surface the error to the console for debugging; Sentry (if wired) also captures it.
    console.error(error);
  }, [error]);

  return (
    <div
      className="min-h-[60vh] flex flex-col items-center justify-center text-center px-6 py-16"
      style={{ color: "var(--pr-text-primary)" }}
    >
      <div
        className="h-16 w-16 rounded-full inline-flex items-center justify-center mb-5"
        style={{
          background: "color-mix(in srgb, var(--pr-danger) 12%, transparent)",
          color: "var(--pr-danger)",
        }}
      >
        <AlertTriangle size={30} strokeWidth={1.6} />
      </div>
      <h1 className="text-xl font-semibold">Something went wrong</h1>
      <p className="mt-2 text-sm max-w-md" style={{ color: "var(--pr-text-secondary)" }}>
        An unexpected error stopped this page from loading. You can try again, or head back to your
        dashboard.
      </p>
      {error.digest && (
        <p className="mt-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>
          Reference: {error.digest}
        </p>
      )}
      <div className="mt-6 flex items-center gap-2">
        <Button onClick={() => reset()}>
          <RotateCcw size={14} /> Try again
        </Button>
        <Link href="/dashboard">
          <Button variant="secondary">
            <Home size={14} /> Go to dashboard
          </Button>
        </Link>
      </div>
    </div>
  );
}
