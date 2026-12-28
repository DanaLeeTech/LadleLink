import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

// Demo and Android builds leave Thermomix out. Static imports would still bundle the
// Thermomix modules (including the accessory catalogue), so swap them for empty stubs.
const THERMOMIX_MODULE =
  /(?:^|\/)(?:components\/Thermomix[A-Za-z]*|components\/BowlCapacityWarning|components\/StepTextWithUnits|lib\/thermomix(?:-[a-z-]+)?|pages\/ThermomixReviewPage)(?:\.(?:tsx?|jsx?))?$/;
const STUB_PREFIX = "\0thermomix-stub:";
function thermomixDemoStub() {
  return {
    name: "thermomix-demo-stub",
    enforce: "pre" as const,
    resolveId(source: string, importer?: string) {
      const clean = source.split("?")[0] ?? source;
      if (!THERMOMIX_MODULE.test(clean) || /\.test\./.test(clean)) return null;
      const base = importer ? importer.slice(0, importer.lastIndexOf("/")) : process.cwd();
      const resolved = clean.startsWith(".") ? `${base}/${clean}` : clean;
      return `${STUB_PREFIX}${resolved}`;
    },
    load(id: string) {
      if (!id.startsWith(STUB_PREFIX)) return null;
      const target = id.slice(STUB_PREFIX.length);
      let source = "";
      for (const candidate of [target, `${target}.ts`, `${target}.tsx`]) {
        try {
          source = readFileSync(candidate, "utf8");
          break;
        } catch {
          /* try next */
        }
      }
      const names = new Set<string>();
      for (const match of source.matchAll(
        /export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z0-9_$]+)/g
      )) {
        names.add(match[1]!);
      }
      for (const match of source.matchAll(/export\s*\{([^}]+)\}/g)) {
        for (const part of match[1]!.split(",")) {
          const piece = part.trim();
          if (!piece || piece.startsWith("type ")) continue;
          const name = piece.split(/\s+as\s+/).pop()?.trim();
          if (name) names.add(name);
        }
      }
      const lines = [...names].map((name) => `export const ${name} = () => null;`);
      lines.push("export default () => null;");
      return lines.join("\n");
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    ...(process.env.FF_DEMO_BUILD === "1" || process.env.FF_CAPACITOR_BUILD === "1"
      ? [thermomixDemoStub()]
      : []),
  ],
  // Absolute "/" for Docker/web deep links; relative "./" for Capacitor;
  // the GitHub Pages demo is served from the repo subpath.
  base:
    process.env.FF_DEMO_BUILD === "1"
      ? "/LadleLink/"
      : process.env.FF_CAPACITOR_BUILD === "1"
        ? "./"
        : "/",
  define: {
    // Demo build: browser-only storage. See apps/web/src/data/demo.ts
    __DEMO_MODE__: JSON.stringify(process.env.FF_DEMO_BUILD === "1"),
    // Thermomix is full self-hosted web only; removed from the demo and Android bundles.
    __THERMOMIX_UI__: JSON.stringify(
      process.env.FF_DEMO_BUILD !== "1" && process.env.FF_CAPACITOR_BUILD !== "1"
    ),
    // Optional last-resort fetch Worker for demo import (Pages workflow secret).
    __IMPORT_WORKER_URL__: JSON.stringify(process.env.VITE_IMPORT_WORKER_URL ?? ""),
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8080",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  optimizeDeps: {
    include: ["cheerio", "@ladlelink/parser"],
  },
});
