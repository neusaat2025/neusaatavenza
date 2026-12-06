// Destructive routes must be governed by the tenant's RBAC matrix, at `full`.
//
// Two layers are involved and they do different jobs:
//
//   * `rbacGuard` (a global preHandler, index.ts:318) enforces the matrix at
//     **write** level for every write method. That is the floor.
//   * a destructive route additionally requires **full**, because deleting is
//     not the same permission as editing.
//
// These five deletes were guarded by `requireRole(["admin","super_admin"])`,
// which ignored the matrix entirely: a tenant that granted `chemists: full` to
// managers still got a 403, and the mobile client — which gates its Delete
// control on the same matrix — showed a button the server would refuse.
//
// `app.requirePermission` (plugins/auth.ts) already existed for exactly this
// and was referenced by no route at all.
//
// A source-level check because the defect is a wrong guard at a call site: an
// integration test would need a live DB and would not stop the next route from
// being added with the old pattern.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const HERE = new URL(".", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

/** Route file → the RBAC module id its records belong to. */
const DESTRUCTIVE_ROUTES: Record<string, string> = {
  "org.ts": "org",
  "farms.ts": "farms",
  "schemes.ts": "schemes",
  "batches.ts": "batches",
  "chemists.ts": "chemists",
};

describe("destructive routes are matrix-governed", () => {
  for (const [file, moduleId] of Object.entries(DESTRUCTIVE_ROUTES)) {
    it(`${file} requires ${moduleId}:full to delete`, () => {
      const source = readFileSync(join(HERE, file), "utf8");
      const deleteLine = source
        .split("\n")
        .find((l) => l.includes('app.delete("/:id"'));

      expect(deleteLine, `${file} has no /:id delete route`).toBeDefined();
      expect(deleteLine).toContain(`app.requirePermission("${moduleId}", "full")`);
    });

    it(`${file} does not hardcode a role list on delete`, () => {
      // The specific regression: a hardcoded role list silently overrides
      // whatever the tenant configured.
      const source = readFileSync(join(HERE, file), "utf8");
      const deleteLine = source
        .split("\n")
        .find((l) => l.includes('app.delete("/:id"'));

      expect(deleteLine).not.toContain("requireRole");
    });
  }

  it("requires full rather than write, which the global guard already covers", () => {
    // If a delete only asked for `write`, it would add nothing over rbacGuard
    // and every editor would also be a deleter.
    for (const [file, moduleId] of Object.entries(DESTRUCTIVE_ROUTES)) {
      const source = readFileSync(join(HERE, file), "utf8");
      expect(source, file).not.toContain(`app.requirePermission("${moduleId}", "write")`);
    }
  });
});
