import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { diskStore, imageType, s3Store, type ImageStore } from "../../server/images";
import { readConfig } from "../../server/config";

/** Understands the four requests we make. It shows that they are signed and well formed, not that a certain hosting works. */
function fakeS3() {
  const objects = new Map<string, Buffer>();
  const unsigned: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk)).on("end", () => {
      const url = new URL(req.url!, "http://s3");
      const key = decodeURIComponent(url.pathname).replace("/photos/", "");
      if (!req.headers.authorization?.startsWith("AWS4-HMAC-SHA256")) unsigned.push(req.url!);
      if (req.method === "PUT") { objects.set(key, Buffer.concat(chunks)); res.end(); }
      else if (req.method === "POST") { for (const [, name] of Buffer.concat(chunks).toString().matchAll(/<Key>(.*?)<\/Key>/g)) objects.delete(name); res.end("<DeleteResult/>"); }
      else if (url.searchParams.has("list-type")) res.end(`<ListBucketResult>${[...objects.keys()].filter((name) => name.startsWith(url.searchParams.get("prefix")!)).map((name) => `<Contents><Key>${name}</Key></Contents>`).join("")}</ListBucketResult>`);
      else if (objects.has(key)) res.end(objects.get(key));
      else { res.statusCode = 404; res.end("<Error><Code>NoSuchKey</Code></Error>"); }
    });
  });
  return { server, objects, unsigned };
}

describe("where photos are kept", () => {
  const s3 = fakeS3();
  let folder: string;
  const stores: Record<string, ImageStore> = {};
  beforeAll(async () => {
    folder = await mkdtemp(path.join(tmpdir(), "veya-store-"));
    await new Promise<void>((done) => (s3.server as Server).listen(0, "127.0.0.1", done));
    stores.disk = diskStore(folder);
    stores.s3 = s3Store({ endpoint: `http://127.0.0.1:${(s3.server.address() as AddressInfo).port}`, region: "kz", bucket: "photos", accessKeyId: "key", secretAccessKey: "secret" });
  });
  afterAll(async () => { s3.server.close(); await rm(folder, { recursive: true }); });

  it.each(["disk", "s3"])("%s: keeps, returns and removes the images of one screening", async (name) => {
    const store = stores[name];
    await store.put("clinic/one/a", Buffer.from("A"));
    await store.put("clinic/one/b", Buffer.from("B"));
    await store.put("clinic/two/a", Buffer.from("C"));
    expect((await store.get("clinic/one/b")).toString()).toBe("B");
    await store.removeAll("clinic/one");
    await expect(store.get("clinic/one/a")).rejects.toThrow();
    expect((await store.get("clinic/two/a")).toString()).toBe("C");
  });
  it("signs every request to S3", () => expect(s3.unsigned).toEqual([]));

  it("knows a photo by its content", () => {
    expect(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(imageType(Buffer.from("RIFF0000WEBP"))).toBe("image/webp");
    expect(imageType(Buffer.from("<svg onload=alert(1)>"))).toBeNull();
    expect(imageType(Buffer.alloc(0))).toBeNull();
  });
});

describe("real patients are allowed only when the data stays in Kazakhstan", () => {
  const allowed = (settings: Record<string, string>) => readConfig(settings as NodeJS.ProcessEnv).realPatients;
  const home = { DATA_IN_KAZAKHSTAN: "yes", AI_URL: "http://ai:8000", DATA_KEY: "ab".repeat(32) };
  it.each([
    [home, true],
    [{ AI_URL: "http://ai:8000" }, false],
    [{ ...home, AI_URL: "https://veya-inference.onrender.com" }, false],
    [{ ...home, VERCEL: "1" }, false],
  ])("%j → %s", (settings, expected) => expect(allowed(settings)).toBe(expected));
});
