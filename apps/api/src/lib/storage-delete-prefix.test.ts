import { mkdtempSync, mkdirSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "avenza-storage-"));
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = dir;
const { deletePrefix, uploadFile } = await import("./storage.js");

describe("deletePrefix on the local driver", () => {
  it("removes one company's folder and one person's avatar, and nothing else", async () => {
    await uploadFile({ key: "receipts/t1/a.png", body: "x", contentType: "image/png" });
    await uploadFile({ key: "receipts/t1/sub/b.pdf", body: "x" });
    await uploadFile({ key: "receipts/t2/c.png", body: "x" });
    await uploadFile({ key: "avatars/u1.png", body: "x" });
    await uploadFile({ key: "avatars/u10.png", body: "x" });
    await uploadFile({ key: "avatars/u2.png", body: "x" });

    expect(await deletePrefix("receipts/t1/")).toBe(2);
    expect(existsSync(join(dir, "receipts", "t1"))).toBe(false);
    expect(existsSync(join(dir, "receipts", "t2", "c.png"))).toBe(true);

    expect(await deletePrefix("avatars/u1.")).toBe(1);
    expect(readdirSync(join(dir, "avatars")).filter((n) => !n.endsWith(".type")).sort()).toEqual(["u10.png", "u2.png"]);
    expect(await deletePrefix("hr-documents/t9/")).toBe(0);
  });

  it("refuses a prefix that could reach the whole bucket or outside it", async () => {
    mkdirSync(join(dir, "keep"), { recursive: true });
    writeFileSync(join(dir, "keep", "x"), "x");
    for (const bad of ["", "/", "receipts/", "receipts", "../x/y", "a/../../etc"]) {
      await expect(deletePrefix(bad), bad).rejects.toThrow(/bad_prefix|bad_key/);
    }
    expect(existsSync(join(dir, "keep", "x"))).toBe(true);
  });
});
