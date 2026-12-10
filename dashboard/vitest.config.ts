import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname) } },
  oxc: { jsx: { runtime: "automatic" } }, // components are .tsx; tsconfig has jsx: preserve for Next
  test: { include: ["tests/**/*.test.ts"], environment: "node" },
});
