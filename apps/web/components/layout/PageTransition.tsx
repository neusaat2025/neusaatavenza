"use client";

import { usePathname } from "next/navigation";

/**
 * A short fade-in each time the page changes. Plain CSS on purpose: the
 * earlier motion exit-then-enter version could stop half way and leave the
 * new page invisible until a reload. With no fill mode, the page is fully
 * visible whenever the animation is not running.
 */
export function PageTransition({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <div key={pathname} className="pr-page-enter h-full">
      {children}
    </div>
  );
}
