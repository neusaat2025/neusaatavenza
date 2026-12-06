"use client";

import { create } from "zustand";

/** Modules the company's plan leaves out (/rbac/effective `notInPlan`). */
export const usePlanStore = create<{ notInPlan: ReadonlySet<string>; set: (modules: string[]) => void }>((set) => ({
  notInPlan: new Set(),
  set: (modules) => set({ notInPlan: new Set(modules) }),
}));
