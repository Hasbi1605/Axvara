import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

type Database = { exec: (sql: string) => void; close: () => void };

function pickFastTmpBase(): string {
  if (process.platform === "linux") {
    try {
      fs.accessSync("/dev/shm", fs.constants.W_OK);
      return "/dev/shm";
    } catch {
      // Fall back to os.tmpdir() when /dev/shm is unavailable or read-only.
    }
  }
  return os.tmpdir();
}

export default function setupD1Template(): () => void {
  const schemaPath = path.resolve(process.cwd(), "drizzle/schema.sql");
  const schemaSql = fs.readFileSync(schemaPath, "utf8");
  const schemaHash = createHash("sha256").update(schemaSql).digest("hex").slice(0, 16);

  const tmpDir = path.join(
    pickFastTmpBase(),
    `axvara-vitest-d1-${process.pid}-${randomBytes(4).toString("hex")}`,
  );
  fs.mkdirSync(tmpDir, { recursive: true });

  const templatePath = path.join(tmpDir, `template-${schemaHash}.sqlite`);
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
    DatabaseSync: new (filePath: string) => Database;
  };

  const db = new DatabaseSync(templatePath);
  try {
    db.exec("PRAGMA page_size=1024; PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;");
    db.exec(schemaSql);
    db.exec("DELETE FROM product_variants; DELETE FROM products;");
    db.exec("VACUUM;");
  } finally {
    db.close();
  }

  process.env.AXVARA_D1_TEMPLATE_DB = templatePath;
  process.env.AXVARA_D1_TMP_DIR = tmpDir;
  process.env.AXVARA_D1_SCHEMA_HASH = schemaHash;

  return () => {
    delete process.env.AXVARA_D1_TEMPLATE_DB;
    delete process.env.AXVARA_D1_TMP_DIR;
    delete process.env.AXVARA_D1_SCHEMA_HASH;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup on exit.
    }
  };
}
