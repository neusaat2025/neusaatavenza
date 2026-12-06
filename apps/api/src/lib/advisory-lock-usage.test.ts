/**
 * Advisory locks have to be taken with the right Prisma call.
 *
 * `pg_advisory_xact_lock()` returns **void**. `$queryRaw` reads rows back and
 * hands every column to Prisma's deserializer, which has no mapping for `void`
 * and throws:
 *
 *     Failed to deserialize column of type 'void'.
 *
 * It is a runtime failure, not a type error, so nothing catches it before
 * deployment — and no unit test catches it either, because every test in this
 * repo mocks Prisma and a mock happily returns whatever it is told to. Fifteen
 * call sites shipped this way across orders, secondary orders, tour plans, order
 * documents, the order workflow and the admin order-document settings. Each one
 * was a 500 on a write path the moment it ran against a real database, while
 * every read on the same route kept working.
 *
 * `$executeRaw` does not deserialize columns, so it is the correct call for a
 * statement whose result is not read. `pg_try_advisory_xact_lock()` is the
 * exception in the other direction: it returns a boolean the caller genuinely
 * needs, so those stay on `$queryRaw`.
 *
 * This reads the source because that is the only place the distinction is
 * visible.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}

/** Every line taking an advisory lock, with the file and line number. */
function lockLines() {
  return sourceFiles(SRC).flatMap((path) =>
    readFileSync(path, "utf8")
      .split(/\r?\n/)
      .map((text, i) => ({ where: `${path.slice(SRC.length + 1)}:${i + 1}`, text }))
      .filter((line) => /pg_(try_)?advisory_(xact_)?lock\s*\(/.test(line.text)),
  );
}

describe("taking an advisory lock", () => {
  it("finds the call sites it is meant to guard", () => {
    // Without this the two rules below would pass on an empty list.
    expect(lockLines().length).toBeGreaterThan(10);
  });

  it("never reads back a lock that returns void", () => {
    // The bug itself. `$queryRaw` on `pg_advisory_xact_lock` is a guaranteed
    // 500 against a real database and a silent pass against every mock.
    const offenders = lockLines()
      .filter((line) => /pg_advisory_(xact_)?lock/.test(line.text) && !/pg_try_/.test(line.text))
      .filter((line) => line.text.includes("$queryRaw"))
      .map((line) => line.where);

    expect(
      offenders,
      `use $executeRaw — pg_advisory_xact_lock returns void and $queryRaw cannot deserialize it:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });

  it("still reads back the try-lock, whose boolean is the whole point", () => {
    // The opposite mistake: switching these to `$executeRaw` would throw the
    // answer away, and the caller would carry on as though it held a lock it
    // had in fact failed to take.
    const offenders = lockLines()
      .filter((line) => /pg_try_advisory_/.test(line.text))
      .filter((line) => !line.text.includes("$queryRaw"))
      .map((line) => line.where);

    expect(offenders, `these must keep $queryRaw to read the lock result:\n${offenders.join("\n")}`)
      .toEqual([]);
  });
});
