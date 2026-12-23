import { defineConfig } from "vite-plus";

// An extension is several entry points, not one page: three HTML pages, the service worker and two content scripts, each built to a
// stable name (the manifest points at them) with relative URLs (extension pages are not served from a domain root).
export default defineConfig({
  base: "./",
  build: {
    target: "chrome126",
    modulePreload: false,
    rollupOptions: {
      input: {
        popup: "popup.html",
        offscreen: "offscreen.html",
        recordings: "recordings.html",
        background: "src/background.ts",
        "meet-main": "src/meet-main.ts",
        "meet-relay": "src/meet-relay.ts",
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        // Content scripts are classic scripts: wrapped, their names stay out of Meet's page (meet-main runs in it).
        banner: (c) => (c.name.startsWith("meet-") ? "(() => {" : ""),
        footer: (c) => (c.name.startsWith("meet-") ? "})();" : ""),
      },
    },
  },
  fmt: { ignorePatterns: ["dist/**"] },
  lint: { ignorePatterns: ["dist/**"] },
  test: { include: ["src/**/*.test.ts"] },
});
