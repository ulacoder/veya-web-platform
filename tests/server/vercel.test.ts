import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { SECURITY_HEADERS } from "../../server/http";

const ROOT = path.resolve(import.meta.dirname, "../..");

it("the pages Vercel serves itself get the same security headers", async () => {
  const { headers } = JSON.parse(await readFile(path.join(ROOT, "vercel.json"), "utf8"));
  expect(Object.fromEntries(headers[0].headers.map(({ key, value }: { key: string; value: string }) => [key, value]))).toEqual(SECURITY_HEADERS);
});

// Vercel turns each .ts file into .js and does not bundle them, so an import without ".js" fails only there.
it("the function starts from separate files, and says that there is no database", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "veya-vercel-"));
  try {
    execFileSync(path.join(ROOT, "node_modules/.bin/esbuild"), ["api/index.ts", "server/*.ts", "client/src/lib/clinical.ts", "client/src/lib/frames.ts", "--format=esm", `--outdir=${folder}`, "--outbase=."], { cwd: ROOT, stdio: "pipe" });
    await symlink(path.join(ROOT, "node_modules"), path.join(folder, "node_modules"));
    await writeFile(path.join(folder, "package.json"), '{"type":"module"}');
    await writeFile(path.join(folder, "ask.js"), `
      import { createServer } from "node:http";
      const { default: app } = await import("./api/index.js");
      const server = createServer(app).listen(0, async () => {
        const base = "http://127.0.0.1:" + server.address().port;
        console.log(JSON.stringify([await (await fetch(base + "/api/status")).json(), (await fetch(base + "/api/session")).status]));
        server.close(); process.exit(0);
      });`);
    const { DATABASE_URL: _, ...environment } = process.env;
    const lines = execFileSync("node", ["ask.js"], { cwd: folder, env: { ...environment, VERCEL: "1" } }).toString().trim().split("\n");
    expect(JSON.parse(lines.at(-1)!)).toEqual([{ service: "veya", database: "off", signup: "closed", mail: false, realPatients: false }, 503]);
  } finally { await rm(folder, { recursive: true }); }
});
