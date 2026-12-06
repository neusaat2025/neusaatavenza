"use client";

import { createContext, useContext, useEffect, useState } from "react";

type Theme = "light" | "dark";
export type ThemePreference = Theme | "system";


const DEFAULT_PREFERENCE: ThemePreference = "light";

interface Ctx {
  theme: Theme;
  preference: ThemePreference;
  toggle: () => void;
  setPreference: (value: ThemePreference) => void;
}

const ThemeCtx = createContext<Ctx | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<Theme>("light");
  const [preference, setPreferenceState] = useState<ThemePreference>("light");

  useEffect(() => {
    const saved = (localStorage.getItem("pr_theme") as ThemePreference | null) ?? DEFAULT_PREFERENCE;
    setPreferenceState(saved);
    sync(saved);

    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if ((localStorage.getItem("pr_theme") as ThemePreference | null) === "system") sync("system");
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  function resolvePreference(value: ThemePreference): Theme {
    if (value === "system") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    return value;
  }

  function apply(t: Theme) {
    const el = document.documentElement;
    el.classList.toggle("dark", t === "dark");
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", t === "dark" ? "#030712" : "#f9fafb");
  }

  function sync(value: ThemePreference) {
    const next = resolvePreference(value);
    apply(next);
    setTheme(next);
  }

  function setPreference(value: ThemePreference) {
    localStorage.setItem("pr_theme", value);
    setPreferenceState(value);
    sync(value);
  }

  function toggle() {
    setPreference(theme === "dark" ? "light" : "dark");
  }

  return <ThemeCtx.Provider value={{ theme, preference, toggle, setPreference }}>{children}</ThemeCtx.Provider>;
}

export function useTheme() {
  const v = useContext(ThemeCtx);
  if (!v) throw new Error("useTheme must be used inside ThemeProvider");
  return v;
}
