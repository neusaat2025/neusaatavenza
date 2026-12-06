"use client";

import { useEffect, useState } from "react";
import { Rows3, Rows4 } from "lucide-react";

type Density = "comfortable" | "compact";
const KEY = "pr_density";

/** Apply density to <html data-density> and persist. Self-contained (mirrors ThemeToggle). */
export function DensityToggle() {
  const [density, setDensity] = useState<Density>("comfortable");

  useEffect(() => {
    const saved = (localStorage.getItem(KEY) as Density | null) ?? "comfortable";
    setDensity(saved);
    document.documentElement.dataset.density = saved;
  }, []);

  function toggle() {
    const next: Density = density === "comfortable" ? "compact" : "comfortable";
    setDensity(next);
    document.documentElement.dataset.density = next;
    localStorage.setItem(KEY, next);
  }

  const isCompact = density === "compact";
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={isCompact ? "Switch to comfortable density" : "Switch to compact density"}
      title={isCompact ? "Comfortable density" : "Compact density"}
      className="pr-icon-button relative"
    >
      {isCompact ? <Rows4 size={17} /> : <Rows3 size={17} />}
    </button>
  );
}
