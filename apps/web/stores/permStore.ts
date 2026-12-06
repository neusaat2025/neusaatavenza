"use client";

import { create } from "zustand";
import type { AccessLevel } from "@/lib/api";

interface PermState {
  /** module → access level for the current user */
  permissions: Record<string, AccessLevel>;
  loaded: boolean;
  workspace: "standard" | "warehouse";
  aiEnabled: boolean;
  /** People modules handled for the whole company (a company admin, or a custom HR role). */
  companyHr: string[];
  setPermissions: (perms: Record<string, AccessLevel>, workspace?: "standard" | "warehouse", aiEnabled?: boolean, companyHr?: string[]) => void;
  clear: () => void;
  /** Returns true if the user has at least the requested level for a module */
  can: (module: string, level?: AccessLevel) => boolean;
  canAi: (level?: AccessLevel) => boolean;
}

const ORDER: AccessLevel[] = ["none", "read", "write", "full"];

function atLeast(actual: AccessLevel, required: AccessLevel): boolean {
  return ORDER.indexOf(actual) >= ORDER.indexOf(required);
}

/**
 * Built fresh whenever permissions change, so its identity changes with its
 * answers.
 *
 * Nearly every consumer subscribes with `usePermStore((s) => s.can)` — that
 * selects the *function reference*. While `can` was created once, the reference
 * never changed, so a component that had already rendered was never told that
 * permissions had since loaded. It kept the `false` it computed on first paint,
 * and only corrected itself when something else forced a re-render: on the
 * Samples page, Edit / Adjust / Delete appeared only after switching tabs and
 * coming back.
 *
 * Recreating it here is behaviourally identical — it still reads through
 * `get()` — but it makes the subscription honest.
 */
function buildCan(get: () => PermState) {
  return function can(module: string, level: AccessLevel = "read"): boolean {
    const { permissions, loaded } = get();
    // Fail closed: until permissions are known, gate access off. Server-side
    // requireRole guards remain the source of truth — this is defense-in-depth.
    if (!loaded) return false;
    if (module === "client_approvals") return ["doctors", "chemists", "stockists", "farms"].some(key => atLeast(permissions[key] ?? "none", level));
    const actual = permissions[module] ?? "none";
    return atLeast(actual as AccessLevel, level);
  };
}

export const usePermStore = create<PermState>()((set, get) => ({
  permissions: {},
  loaded: false,
  workspace: "standard",
  aiEnabled: false,
  companyHr: [],

  setPermissions(perms, workspace = "standard", aiEnabled = false, companyHr = []) {
    const current = get();
    if (current.loaded && current.workspace === workspace && current.aiEnabled === aiEnabled && current.companyHr.join() === companyHr.join()
      && Object.keys(current.permissions).length === Object.keys(perms).length
      && Object.entries(perms).every(([module, level]) => current.permissions[module] === level)) return;
    set({ permissions: perms, workspace, aiEnabled, companyHr, loaded: true, can: buildCan(get), canAi: buildCanAi(get) });
  },

  clear() {
    set({ permissions: {}, workspace: "standard", aiEnabled: false, companyHr: [], loaded: false, can: buildCan(get), canAi: buildCanAi(get) });
  },

  can: buildCan(get),
  canAi: buildCanAi(get),
}));

function buildCanAi(get: () => PermState) {
  return (level: AccessLevel = "read") => get().aiEnabled && get().can("ai_agent", level);
}
