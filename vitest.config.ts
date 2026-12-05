import { defineConfig } from "vitest/config";
import os from "node:os";
import path from "node:path";

const cpuCount = os.availableParallelism?.() ?? os.cpus().length;
// Vitest 4 defaults to Math.max(cpus - 1, 1), which leaves 1 of 2 cores idle
// on 2-vCPU VPS & GitHub Actions runners. Use both cores on 2-core hosts and
// reserve 1 core for the OS on 3+ core machines (still overridable via CLI /
// VITEST_MAX_WORKERS).
const defaultMaxWorkers = cpuCount <= 2 ? Math.max(cpuCount, 1) : cpuCount - 1;

const forkOnlyTests = [
  // Miniflare SynchronousFetcher (nested worker + Atomics) bisa gagal
  // `(message?.id === id)` saat dijalankan di dalam `pool: "threads"`.
  "tests/**/*.workerd.test.ts",
  "tests/**/*.d1-runtime.test.ts",
  // Node.js hanya menerapkan mutasi runtime `process.env.TZ` pada main thread
  // proses (`pool: "forks"`), bukan pada `worker_threads`.
  "tests/audit-2026-09-20.regression.test.ts",
  "tests/web-payment-order.behavior.test.tsx",
];

export default defineConfig({
  test: {
    maxWorkers: defaultMaxWorkers,
    // Di runner 2-vCPU dengan 2 worker paralel, test jsdom berat (30+ baris DOM)
    // bisa menyentuh batas default 5 dtk saat CPU sibuk; 15 dtk mencegah flake.
    testTimeout: 15_000,
    // Default tetap `node`: mayoritas file test backend tidak butuh DOM dan jsdom
    // memperlambat start. File komponen memilih environment sendiri lewat
    // docblock `// @vitest-environment jsdom` di baris pertama.
    environment: "node",
    globals: true,
    // Bangun 1 template SQLite dari `drizzle/schema.sql` sekali saja per run
    // agar ~2.885 panggilan `createD1Fixture()` cukup menyalin snapshot biner.
    globalSetup: ["./tests/setup/global-d1-template.ts"],
    // jsdom default berjalan di `about:blank` (origin opaque) sehingga
    // localStorage TIDAK tersedia — middleware persist Zustand langsung
    // melempar `Cannot read properties of undefined (reading 'setItem')`.
    // Origin nyata membuat storage aktif.
    environmentOptions: {
      jsdom: { url: "http://localhost:3000" },
    },
    setupFiles: [
      "./tests/setup/jsdom-storage.ts",
      "./tests/setup/telegram-custom-emoji-off.ts",
      "./tests/setup/gopay-wake-off.ts",
    ],
    // Worker threads jauh lebih hemat startup & memori dibanding child_process
    // `forks` untuk mayoritas 660+ file test, sedangkan file Miniflare/workerd
    // dan mutator `process.env.TZ` berjalan terisolasi di `pool: "forks"`.
    projects: [
      {
        extends: true,
        test: {
          name: "threads",
          pool: "threads",
          // `.tsx` sebelumnya TIDAK termasuk, sehingga test komponen apa pun akan
          // diam-diam tidak pernah dijalankan.
          include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
          exclude: forkOnlyTests,
        },
      },
      {
        extends: true,
        test: {
          name: "forks",
          pool: "forks",
          include: forkOnlyTests,
        },
      },
    ],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  // tsconfig.json memakai `jsx: "preserve"` (wajib untuk Next), sehingga
  // transformer oxc bawaan Vitest 4 akan meneruskan JSX apa adanya dan
  // import-analysis gagal. Runtime `automatic` mentransform JSX tanpa
  // memerlukan `import React` di file test.
  oxc: {
    jsx: { runtime: "automatic" },
  },
});
