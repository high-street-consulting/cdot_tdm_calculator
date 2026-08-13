import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Vite + Vitest config for the calculator. Deliberately holds NO `base`: the
// asset base is a per-host decision passed on the command line, so one config
// serves every target (see docs/deployment.md):
//
//   npm run package:iis  --base=./                  CDOT IIS — relative URLs, so
//                                                   the same package works at a
//                                                   site root or /tdm-calc/
//   npm run build:cf     --base=/                   root-served hosts
//   npm run build        --base=/cdot_tdm_calculator/  fixed subpath (historical)
//
// The dev server stays at "/". Anything reading BASE_URL at runtime (public/
// asset URLs in HelpModal, CategoryIcon) must keep working under all three.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5180,
    strictPort: true,
  },
  build: {
    target: "es2022",
    sourcemap: true,
    chunkSizeWarningLimit: 2000, // @arcgis/core is large; expected
  },
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
