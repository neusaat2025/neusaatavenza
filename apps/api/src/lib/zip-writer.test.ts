import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { readZip } from "./zip-read.js";
import { ZipWriter } from "./zip-writer.js";

async function build(files: Record<string, string[]>) {
  const out = new PassThrough();
  const parts: Buffer[] = [];
  out.on("data", (c: Buffer) => parts.push(c));
  const done = new Promise((r) => out.on("end", r));
  const zip = new ZipWriter(out);
  for (const [name, chunks] of Object.entries(files)) {
    await zip.addFile(name, (async function* () { for (const c of chunks) yield c; })());
  }
  await zip.close();
  await done;
  return Buffer.concat(parts);
}

describe("streaming ZIP writer", () => {
  it("writes files that read back byte for byte, names in UTF-8, empty files included", async () => {
    const big = Array.from({ length: 200 }, (_, i) => `row ${i},${"x".repeat(i)}\r\n`);
    const zip = await build({ "a.csv": ["id,name\r\n", "1,Asha\r\n"], "Empty.csv": [], "ಕನ್ನಡ.txt": ["ok"], "big.csv": big });
    const files = readZip(zip);
    expect([...files.keys()]).toEqual(["a.csv", "Empty.csv", "ಕನ್ನಡ.txt", "big.csv"]);
    expect(files.get("a.csv")!.toString()).toBe("id,name\r\n1,Asha\r\n");
    expect(files.get("Empty.csv")!.length).toBe(0);
    expect(files.get("ಕನ್ನಡ.txt")!.toString()).toBe("ok");
    expect(files.get("big.csv")!.toString()).toBe(big.join(""));
    expect(zip.length).toBeLessThan(big.join("").length); // compressed
  });
});
