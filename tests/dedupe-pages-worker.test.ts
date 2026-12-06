import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  SHARED_MANIFEST_FILENAME,
  MAX_WORKER_JS_BYTES,
  dedupePagesWorker,
} = require("../scripts/dedupe-pages-worker.cjs") as {
  SHARED_MANIFEST_FILENAME: string;
  MAX_WORKER_JS_BYTES: number;
  dedupePagesWorker: (
    workerDir?: string,
    options?: { maxWorkerBytes?: number; maxSingleModuleBytes?: number },
  ) => {
    sharedChunks: number;
    modifiedFiles: number;
    beforeBytes: number;
    afterBytes: number;
    savedBytes: number;
    fileCount: number;
  };
};

const tempDirs: string[] = [];

function makeTempWorkerDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axv-dedupe-pages-"));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, "__next-on-pages-dist__/functions/api/admin"), {
    recursive: true,
  });
  fs.mkdirSync(path.join(dir, "__next-on-pages-dist__/manifest"), {
    recursive: true,
  });
  fs.writeFileSync(path.join(dir, "index.js"), "export default {};\n");
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("dedupe-pages-worker", () => {
  it("mengekstrak manifest statis identik lintas .func.js secara idempoten dan menjaga semantik ESM runtime", async () => {
    const workerDir = makeTempWorkerDir();

    const sharedClientModules = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [
        `/workspace/src/components/Comp${i}.tsx`,
        { id: 1000 + i, name: "*", chunks: [`chunk-${i}.js`], async: false },
      ]),
    );
    const sharedStaticRoutes = Array.from({ length: 25 }, (_, i) => ({
      page: `/page-${i}`,
      regex: `^/page-${i}(?:/)?$`,
      routeKeys: {},
      namedRegex: `^/page-${i}(?:/)?$`,
    }));
    const sharedDynamicRoutes = Array.from({ length: 25 }, (_, i) => ({
      page: `/item-${i}/[slug]`,
      regex: `^/item-${i}/([^/]+?)(?:/)?$`,
      routeKeys: { nxtPslug: "nxtPslug" },
      namedRegex: `^/item-${i}/(?<nxtPslug>[^/]+?)(?:/)?$`,
    }));

    const buildFuncSource = (routeName: string, uniqueOnly = false) => {
      const clientMods = uniqueOnly
        ? {
            ...sharedClientModules,
            "/unique/only/here.tsx": { id: 9999, name: "*", chunks: [] },
          }
        : sharedClientModules;
      return [
        `const h = { __RSC_MANIFEST: {} };`,
        `h.__RSC_MANIFEST[${JSON.stringify(routeName)}] = {`,
        `  moduleLoading: { prefix: "/_next/" },`,
        `  clientModules: ${JSON.stringify(clientMods).replace(/"async":false/g, '"async":!1')},`,
        `  entryCSSFiles: { ${JSON.stringify(routeName)}: [] }`,
        `};`,
        `const routeDef = {`,
        `  name: ${JSON.stringify(routeName)},`,
        `  staticRoutes: ${JSON.stringify(sharedStaticRoutes)},`,
        `  dynamicRoutes: ${JSON.stringify(sharedDynamicRoutes)},`,
        `  nextConfig: { basePath: "" }`,
        `};`,
        `export default { h, routeDef };`,
      ].join("\n");
    };

    const fnA = path.join(
      workerDir,
      "__next-on-pages-dist__/functions/index.func.js",
    );
    const fnB = path.join(
      workerDir,
      "__next-on-pages-dist__/functions/api/admin/orders.func.js",
    );
    const fnC = path.join(
      workerDir,
      "__next-on-pages-dist__/functions/api/admin/members.func.js",
    );
    fs.writeFileSync(fnA, buildFuncSource("/page", true));
    fs.writeFileSync(fnB, buildFuncSource("/api/admin/orders/route", false));
    fs.writeFileSync(fnC, buildFuncSource("/api/admin/members/route", false));

    const first = dedupePagesWorker(workerDir);
    expect(first.sharedChunks).toBe(3); // clientModules (B+C), staticRoutes (A+B+C), dynamicRoutes (A+B+C)
    expect(first.modifiedFiles).toBe(3);
    expect(first.savedBytes).toBeGreaterThan(3_000);
    expect(first.afterBytes).toBeLessThan(first.beforeBytes);

    const sharedFile = path.join(
      workerDir,
      "__next-on-pages-dist__/manifest",
      SHARED_MANIFEST_FILENAME,
    );
    expect(fs.existsSync(sharedFile)).toBe(true);

    // Rerunning on an already deduplicated worker is a pure no-op.
    const second = dedupePagesWorker(workerDir);
    expect(second.sharedChunks).toBe(0);
    expect(second.modifiedFiles).toBe(0);
    expect(second.afterBytes).toBe(first.afterBytes);

    // Execute all rewritten modules via native Node ESM import to prove runtime parity.
    const modA = (await import(pathToFileURL(fnA).href)).default;
    const modB = (await import(pathToFileURL(fnB).href)).default;
    const modC = (await import(pathToFileURL(fnC).href)).default;

    expect(modB.h.__RSC_MANIFEST["/api/admin/orders/route"].clientModules).toEqual(
      sharedClientModules,
    );
    expect(modC.h.__RSC_MANIFEST["/api/admin/members/route"].clientModules).toBe(
      modB.h.__RSC_MANIFEST["/api/admin/orders/route"].clientModules,
    );
    expect(
      modA.h.__RSC_MANIFEST["/page"].clientModules["/unique/only/here.tsx"],
    ).toEqual({ id: 9999, name: "*", chunks: [] });
    expect(modA.routeDef.staticRoutes).toEqual(sharedStaticRoutes);
    expect(modB.routeDef.dynamicRoutes).toEqual(sharedDynamicRoutes);
  });

  it("tidak mengekstrak node yang mereferensikan variabel lokal dan menolak bundle melebihi plafon ukuran", () => {
    const workerDir = makeTempWorkerDir();
    const dynamicRef = "x".repeat(900);
    const unsafeSource = [
      `const localSecret = ${JSON.stringify(dynamicRef)};`,
      `const h = { __RSC_MANIFEST: {} };`,
      `h.__RSC_MANIFEST["/r"] = { clientModules: { a: localSecret, pad: ${JSON.stringify(dynamicRef)} } };`,
      `export default h;`,
    ].join("\n");

    fs.writeFileSync(
      path.join(workerDir, "__next-on-pages-dist__/functions/a.func.js"),
      unsafeSource,
    );
    fs.writeFileSync(
      path.join(workerDir, "__next-on-pages-dist__/functions/b.func.js"),
      unsafeSource,
    );

    const res = dedupePagesWorker(workerDir);
    expect(res.sharedChunks).toBe(0);
    expect(res.modifiedFiles).toBe(0);

    expect(() =>
      dedupePagesWorker(workerDir, { maxWorkerBytes: 100 }),
    ).toThrow(/melebihi batas aman/);
  });

  it("terpasang di skrip build:pages setelah patch-pages-routes dengan batas < 25 MiB", () => {
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    expect(pkg.scripts["build:pages"]).toContain(
      "node scripts/patch-pages-routes.js && node scripts/dedupe-pages-worker.cjs",
    );
    expect(MAX_WORKER_JS_BYTES).toBeLessThan(24 * 1024 * 1024);
  });
});
