"use client";

import { create } from "zustand";

interface SearchState {
  open: boolean;
  setOpen: (v: boolean) => void;
}

export const useSearchStore = create<SearchState>()((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));
