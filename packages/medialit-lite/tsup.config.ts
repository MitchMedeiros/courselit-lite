import { defineConfig } from "tsup";

export default defineConfig({
    entry: ["src/index.ts"],
    format: ["esm"],
    target: "node20",
    dts: true,
    clean: true,
    sourcemap: false,
    // Resolved from the app at runtime, so the app and this package share
    // one mongoose connection and one sharp.
    external: ["mongoose", "sharp"],
});
