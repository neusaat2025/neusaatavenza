// Company admins enter URLs the server then calls (webhooks, an external HRMS).
// They must never reach the server's own network: the database, MinIO, Redis,
// the API's metrics, the cloud metadata address, or anything on localhost.
import { describe, expect, it } from "vitest";
import { assertPublicUrl, isPrivateAddress } from "./public-url.js";

const resolveTo = (...addresses: string[]) => async () => addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));

describe("isPrivateAddress", () => {
  it("flags private, loopback, link-local and other internal ranges", () => {
    for (const a of ["10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.14", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fc00::1", "fd12::1", "fe80::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1"]) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
  });
  it("allows public addresses", () => {
    for (const a of ["159.195.67.30", "8.8.8.8", "172.32.0.1", "2606:4700::1"]) expect(isPrivateAddress(a), a).toBe(false);
  });
});

describe("assertPublicUrl", () => {
  it("accepts an https URL that resolves to public addresses", async () => {
    await expect(assertPublicUrl("https://hooks.example.org/x", { resolve: resolveTo("93.184.216.34") })).resolves.toBeInstanceOf(URL);
  });

  it("refuses http unless allowed", async () => {
    await expect(assertPublicUrl("http://hooks.example.org/x", { resolve: resolveTo("93.184.216.34") })).rejects.toThrow(/https/);
    await expect(assertPublicUrl("http://hooks.example.org/x", { allowHttp: true, resolve: resolveTo("93.184.216.34") })).resolves.toBeInstanceOf(URL);
  });

  it("refuses internal hosts by name or by what they resolve to", async () => {
    for (const url of ["https://localhost/x", "https://127.0.0.1/x", "https://[::1]/x", "https://169.254.169.254/latest", "https://10.0.0.5/x"]) {
      await expect(assertPublicUrl(url, { resolve: resolveTo("93.184.216.34") }), url).rejects.toThrow(/public internet/);
    }
    // A Docker service name such as "minio" resolves to a private address.
    await expect(assertPublicUrl("https://minio:9000/", { resolve: resolveTo("172.18.0.4") })).rejects.toThrow(/public internet/);
    // Any private answer is enough to refuse (no picking the public one).
    await expect(assertPublicUrl("https://mixed.example.org/", { resolve: resolveTo("93.184.216.34", "10.0.0.1") })).rejects.toThrow(/public internet/);
  });

  it("refuses names that do not resolve, credentials in the URL, and other schemes", async () => {
    await expect(assertPublicUrl("https://nowhere.invalid/", { resolve: async () => { throw new Error("ENOTFOUND"); } })).rejects.toThrow(/could not be found/);
    await expect(assertPublicUrl("https://user:pass@hooks.example.org/", { resolve: resolveTo("93.184.216.34") })).rejects.toThrow(/user name or password/);
    await expect(assertPublicUrl("ftp://hooks.example.org/", { allowHttp: true, resolve: resolveTo("93.184.216.34") })).rejects.toThrow(/https/);
    await expect(assertPublicUrl("not a url", { resolve: resolveTo("93.184.216.34") })).rejects.toThrow(/valid web address/);
  });
});
