import { realpathSync } from "node:fs";
import { relative } from "node:path";

// pnpm links the public package directory. Trace the physical assets so the
// function never contains both a symlink and children under that same link.
const chromiumAssets = "./" + relative(process.cwd(),
  realpathSync("node_modules/@sparticuz/chromium/bin")).replaceAll("\\", "/") + "/*.br";

/** @type {import('next').NextConfig} */
const nextConfig = {
  compress: true,
  // Production builds were exhausting the 8 GB build machine while compiling:
  // restoring and re-serialising the persistent webpack cache (425 MB for the
  // OpsPulse project) on top of the compile itself. Keep the compile cache in
  // memory only for production builds; `next dev` keeps its disk cache.
  webpack: (config, { dev, isServer, webpack }) => {
    if (config.cache && !dev) config.cache = Object.freeze({ type: "memory" });
    // @resvg/resvg-js ships a prebuilt native .node binary; webpack cannot parse it.
    // satori imports it transitively. Both are only used in Node.js Route Handlers,
    // so marking them external is safe and correct.
    if (isServer) {
      // Datoms cards import the Cloudflare wasm renderer as a fallback. That
      // package is not a portal dependency; Vercel uses native resvg-js.
      config.externals = [
        ...(config.externals ?? []),
        "@resvg/resvg-js",
        "satori",
        "@resvg/resvg-wasm",
        /^@resvg\/resvg-wasm(\/|$)/
      ];
      if (typeof webpack?.IgnorePlugin === "function") {
        config.plugins.push(
          new webpack.IgnorePlugin({
            resourceRegExp: /^@resvg\/resvg-wasm(\/|$)/
          }),
          new webpack.IgnorePlugin({
            resourceRegExp: /resvg-wasm\.mjs$/
          })
        );
      }
    }
    return config;
  },
  experimental: {
    serverComponentsExternalPackages: ["@sparticuz/chromium", "puppeteer-core", "exceljs"],
    // A custom webpack function turns the separate build worker off by default;
    // keep it on so each compilation's memory is released when it finishes.
    webpackBuildWorker: true,
    // Default 1 MB body limit rejects WhatsApp images (typically 2–5 MB each).
    // Expense requests allow up to 3 image files; 20 MB gives safe headroom.
    serverActions: {
      bodySizeLimit: "20mb"
    },
    outputFileTracingIncludes: {
      "/api/cron/lsc-redisputes": [chromiumAssets],
      "/api/ops-pulse/physical-audit/export": ["./assets/report-fonts/**/*"],
      "/api/ops-pulse/physical-audit/reports": ["./assets/report-fonts/**/*"],
      "/api/cron/report-bot": ["./assets/report-fonts/**/*"],
      "/api/ops-pulse/ai-report": ["./assets/report-fonts/**/*"],
      "/api/ops-pulse/store-audits/report/*": ["./assets/report-fonts/**/*"],
      "/ops-pulse/store-audits": ["./assets/report-fonts/**/*"],
      "/api/ops-pulse/audits/export": ["./assets/report-fonts/**/*"],
      "/api/ops-pulse/reports/reviews": ["./assets/report-fonts/**/*"],
      "/api/ops-pulse/audits/report/*": ["./assets/report-fonts/**/*"],
      "/ops-pulse/audits": ["./assets/report-fonts/**/*"],
      "/api/cron/dark-store-ppi": ["./src/app/api/cron/dark-store-ppi/*.ttf"],
      "/api/cron/datoms-alerts": [
        "./src/app/api/cron/dark-store-ppi/*.ttf",
        "./src/app/api/cron/datoms-alerts/*.ttf",
        "./workers/datoms-alerts/fonts/*.ttf"
      ],
      "/api/ops-pulse/operations/datoms": [
        "./src/app/api/cron/dark-store-ppi/*.ttf",
        "./src/app/api/cron/datoms-alerts/*.ttf",
        "./workers/datoms-alerts/fonts/*.ttf"
      ],
    },
    optimizePackageImports: ["lucide-react"]
  }
};

export default nextConfig;
