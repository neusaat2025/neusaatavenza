"use client";

import { create } from "zustand";
import type { Renewal } from "@/lib/renewal";

/** The company's paid period, from /rbac/effective, for the renewal banner. */
export const useRenewalStore = create<{ renewal: Renewal | null; set: (r: Renewal | null) => void }>((set) => ({
  renewal: null,
  set: (renewal) => set({ renewal }),
}));
