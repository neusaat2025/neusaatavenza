import Link from "next/link";
import { Compass, Home } from "lucide-react";
import { Button } from "@/components/ui/Button";

export default function NotFound() {
  return (
    <div
      className="min-h-[60vh] flex flex-col items-center justify-center text-center px-6 py-16"
      style={{ color: "var(--pr-text-primary)" }}
    >
      <div
        className="mb-5 inline-flex h-14 w-14 items-center justify-center rounded-(--pr-radius-sm)"
        style={{
          background: "color-mix(in srgb, var(--pr-brand-500) 12%, transparent)",
          color: "var(--pr-brand-600)",
        }}
      >
        <Compass size={30} strokeWidth={1.6} />
      </div>
      <p className="text-3xl font-semibold">404</p>
      <h1 className="mt-1 text-xl font-semibold">Page not found</h1>
      <p className="mt-2 text-sm max-w-md" style={{ color: "var(--pr-text-secondary)" }}>
        The page you're looking for doesn't exist or may have been moved.
      </p>
      <div className="mt-6">
        <Link href="/dashboard">
          <Button>
            <Home size={14} /> Back to dashboard
          </Button>
        </Link>
      </div>
    </div>
  );
}
