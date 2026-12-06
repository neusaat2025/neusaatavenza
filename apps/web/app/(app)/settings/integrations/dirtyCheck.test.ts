// The HRMS settings form's "is anything unsaved" check must list every value it
// compares.
//
// `isDirty` is a `useMemo`, so it only re-runs when something in its dependency
// list changes. When the custody picker was added, `custodyIds` went into the
// comparison but not into that list — so ticking a custody box never re-ran the
// check, the button stayed on "No changes", and the setting could not be saved.
// Nothing caught it: this app has no react-hooks lint rule and no component test
// harness.
//
// So this reads the source. For every piece of form state declared with
// `useState`, if the comparison reads it, the dependency list has to name it.
// Adding a fourth picker without its dependency fails here rather than in a
// user's hands.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(join(__dirname, "page.tsx"), "utf8");

/** The `isDirty` memo: the comparison body, and the dependency list after it. */
function isDirtyMemo() {
  const start = source.indexOf("const isDirty = useMemo(");
  expect(start, "isDirty memo not found").toBeGreaterThan(-1);
  const end = source.indexOf(");", source.indexOf("],", start));
  const block = source.slice(start, end);
  const depsStart = block.lastIndexOf("[");
  return {
    body: block.slice(0, depsStart),
    deps: block
      .slice(depsStart)
      .replace(/\/\/.*$/gm, "")
      .split(/[^A-Za-z0-9_]+/)
      .filter(Boolean),
  };
}

/** Every `const [name, setName] = useState` in the component. */
const stateNames = [...source.matchAll(/const \[(\w+), set\w+\]\s*=\s*useState/g)].map((m) => m[1]!);

describe("the unsaved-changes check", () => {
  it("finds the form state it is meant to guard", () => {
    // If the scan finds nothing, the test below would pass vacuously.
    expect(stateNames).toEqual(expect.arrayContaining(["departmentIds", "divisionIds", "custodyIds"]));
  });

  it("depends on every piece of state it compares", () => {
    const { body, deps } = isDirtyMemo();
    const read = stateNames.filter((name) => new RegExp(`\\b${name}\\b`).test(body));
    const missing = read.filter((name) => !deps.includes(name));
    expect(missing, `compared in isDirty but missing from its dependency list: ${missing.join(", ")}`)
      .toEqual([]);
  });

  it("compares the custody selection at all", () => {
    // The other way this could break: the dependency is there, the comparison
    // is not, and the button still never lights up.
    expect(isDirtyMemo().body).toMatch(/\bcustodyIds\b/);
  });
});
