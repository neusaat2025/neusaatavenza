"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { immer } from "zustand/middleware/immer";

export type NavMode = "sidebar" | "tabbar";

interface NavState {
  navMode: NavMode;
  sidebarCollapsed: boolean;
  mobileOpen: boolean;
  setNavMode: (mode: NavMode) => void;
  toggleNavMode: () => void;
  toggleSidebar: () => void;
  setSidebarCollapsed: (v: boolean) => void;
  setMobileOpen: (v: boolean) => void;
}

export const useNavStore = create<NavState>()(
  persist(
    immer((set) => ({
      navMode: "sidebar",
      sidebarCollapsed: false,
      mobileOpen: false,
      setNavMode: (mode) =>
        set((s) => {
          s.navMode = mode;
        }),
      toggleNavMode: () =>
        set((s) => {
          s.navMode = s.navMode === "sidebar" ? "tabbar" : "sidebar";
        }),
      toggleSidebar: () =>
        set((s) => {
          s.sidebarCollapsed = !s.sidebarCollapsed;
        }),
      setSidebarCollapsed: (v) =>
        set((s) => {
          s.sidebarCollapsed = v;
        }),
      setMobileOpen: (v) =>
        set((s) => {
          s.mobileOpen = v;
        }),
    })),
    {
      name: "pr_nav_mode",
      partialize: (s) => ({ navMode: s.navMode, sidebarCollapsed: s.sidebarCollapsed }),
    },
  ),
);
