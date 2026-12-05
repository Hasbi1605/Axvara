import os from "node:os";

const cpuCount = os.availableParallelism?.() ?? os.cpus().length;
const buildCpus = cpuCount <= 2 ? Math.max(cpuCount, 1) : cpuCount - 1;

/** @type {import('next').NextConfig} */
const nextConfig = {
  async headers() {
    // Fallback headers for static assets not covered by middleware (defense in depth)
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
        ],
      },
    ];
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com" },
      { protocol: "https", hostname: "picsum.photos" },
    ],
  },
  typescript: {
    tsconfigPath: "./tsconfig.build.json",
    // CI runs `npx tsc --noEmit` right before `npm run build:pages`; allow
    // skipping the duplicate type-check pass only when explicitly opted in.
    ignoreBuildErrors: process.env.NEXT_SKIP_TYPECHECK === "1",
  },
  eslint: {
    ignoreDuringBuilds: process.env.NEXT_SKIP_LINT === "1",
  },
  experimental: {
    cpus: buildCpus,
    parallelServerCompiles: true,
    parallelServerBuildTraces: true,
    webpackMemoryOptimizations: true,
    optimizePackageImports: [
      "@radix-ui/react-alert-dialog",
      "@radix-ui/react-checkbox",
      "@radix-ui/react-dialog",
      "@radix-ui/react-dropdown-menu",
      "@radix-ui/react-label",
      "@radix-ui/react-popover",
      "@radix-ui/react-select",
      "@radix-ui/react-separator",
      "@radix-ui/react-slot",
      "@radix-ui/react-switch",
      "@radix-ui/react-tabs",
      "@radix-ui/react-tooltip",
      "@dnd-kit/core",
      "@dnd-kit/sortable",
      "@dnd-kit/utilities",
      "@tiptap/react",
      "@tiptap/starter-kit",
    ],
  },
};

export default nextConfig;
