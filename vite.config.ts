import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [
    react(),
    {
      name: "offline-shell-manifest",
      generateBundle(_, bundle) {
        const version = createHash("sha256")
          .update(Object.keys(bundle).join(","))
          .digest("hex")
          .slice(0, 12);
        this.emitFile({
          type: "asset",
          fileName: "notification-sw.js",
          source: readFileSync(
            new URL("./public/notification-sw.js", import.meta.url),
            "utf8",
          ).replace("seket-shell-v1", `seket-shell-${version}`),
        });

        this.emitFile({
          type: "asset",
          fileName: "offline-assets.json",
          source: JSON.stringify([
            "./",
            ...Object.keys(bundle).filter((name) => /\.(js|css)$/.test(name)),
          ]),
        });
      },
    },
  ],
  base: process.env.VITE_BASE_PATH || "/",
  build: {
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          mui: ["@mui/material", "@emotion/react", "@emotion/styled"],
          supabase: ["@supabase/supabase-js"],
        },
      },
    },
  },
});
