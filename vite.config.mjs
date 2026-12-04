import { defineConfig } from "vite";

export default defineConfig({
  root: "viewer",
  base: "./",
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    manifest: "build-manifest.json",
  },
});
