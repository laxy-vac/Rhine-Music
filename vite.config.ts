import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const projectRoot = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  server: {
    // Runtime profiles contain locked Chromium databases and build caches.
    // They are never source inputs and must not be watched by the dev server.
    watch: { ignored: ["**/.tools/**"] },
  },
  build: {
    rollupOptions: {
      input: {
        app: resolve(projectRoot, "index.html"),
        qualityBenchmark: resolve(projectRoot, "quality-benchmark.html"),
      },
    },
  },
});
