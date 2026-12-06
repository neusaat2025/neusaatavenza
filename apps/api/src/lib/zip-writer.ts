import { crc32, createDeflateRaw } from "node:zlib";
import type { Writable } from "node:stream";
import { once } from "node:events";

/**
 * A minimal streaming ZIP writer (deflate, UTF-8 names, data descriptors), so
 * a large export never has to sit in memory. No ZIP64: each file and the whole
 * archive must stay under 4 GB, which `close()` checks.
 */
export class ZipWriter {
  private offset = 0;
  private entries: Array<{ name: Buffer; crc: number; csize: number; usize: number; offset: number }> = [];

  constructor(private readonly out: Writable) {}

  private async write(buf: Buffer) {
    this.offset += buf.length;
    if (!this.out.write(buf)) await once(this.out, "drain");
  }

  /** Adds one file whose content arrives as chunks. */
  async addFile(name: string, chunks: AsyncIterable<string | Buffer>) {
    const nameBuf = Buffer.from(name, "utf8");
    const start = this.offset;
    const { time, date } = dosTime(new Date());
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0808, 6); // data descriptor follows; UTF-8 name
    header.writeUInt16LE(8, 8); // deflate
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt16LE(nameBuf.length, 26);
    await this.write(header);
    await this.write(nameBuf);

    let crc = 0;
    let usize = 0;
    let csize = 0;
    const deflate = createDeflateRaw();
    const pump = (async () => {
      for await (const out of deflate) {
        csize += (out as Buffer).length;
        await this.write(out as Buffer);
      }
    })();
    for await (const chunk of chunks) {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      crc = crc32(buf, crc);
      usize += buf.length;
      if (!deflate.write(buf)) await once(deflate, "drain");
    }
    deflate.end();
    await pump;

    const desc = Buffer.alloc(16);
    desc.writeUInt32LE(0x08074b50, 0);
    desc.writeUInt32LE(crc >>> 0, 4);
    desc.writeUInt32LE(csize, 8);
    desc.writeUInt32LE(usize, 12);
    await this.write(desc);
    if (usize > 0xffffffff || csize > 0xffffffff) throw new Error(`${name} is too large for a ZIP without ZIP64`);
    this.entries.push({ name: nameBuf, crc: crc >>> 0, csize, usize, offset: start });
  }

  async close() {
    const cdStart = this.offset;
    const { time, date } = dosTime(new Date());
    for (const e of this.entries) {
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE(20, 4);
      h.writeUInt16LE(20, 6);
      h.writeUInt16LE(0x0808, 8);
      h.writeUInt16LE(8, 10);
      h.writeUInt16LE(time, 12);
      h.writeUInt16LE(date, 14);
      h.writeUInt32LE(e.crc, 16);
      h.writeUInt32LE(e.csize, 20);
      h.writeUInt32LE(e.usize, 24);
      h.writeUInt16LE(e.name.length, 28);
      h.writeUInt32LE(e.offset, 42);
      await this.write(h);
      await this.write(e.name);
    }
    const cdSize = this.offset - cdStart;
    if (this.offset > 0xffffffff) throw new Error("The archive is too large for a ZIP without ZIP64");
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(cdSize, 12);
    end.writeUInt32LE(cdStart, 16);
    await this.write(end);
    this.out.end();
  }
}

function dosTime(d: Date) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}
