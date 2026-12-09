import { defineConfig } from "tsup";

// Bundle the workspace core package (it ships TypeScript source) into the API build;
// keep every npm dependency external (bundling CommonJS deps into ESM breaks at runtime).
export default defineConfig({
  entry: ["src/server.ts", "src/vercel.ts"],
  format: ["esm"],
  target: "node20",
  outDir: "dist",
  clean: true,
  noExternal: [/^@chatbot\//],
  skipNodeModulesBundle: true,
});
