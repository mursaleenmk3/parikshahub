import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],

  server: {
    port: 5173,

    proxy: {
      "/api/application": {
        target:
          process.env.APPLICATION_API_URL ??
          "http://localhost:3001",
        changeOrigin: true,
        rewrite: (path) =>
          path.replace(/^\/api\/application/, ""),
      },

      "/api/logistics": {
        target:
          process.env.LOGISTICS_API_URL ??
          "http://localhost:3002",
        changeOrigin: true,
        rewrite: (path) =>
          path.replace(/^\/api\/logistics/, ""),
      },

      "/api/evaluation": {
        target:
          process.env.EVALUATION_API_URL ??
          "http://localhost:3003",
        changeOrigin: true,
        rewrite: (path) =>
          path.replace(/^\/api\/evaluation/, ""),
      },
    },
  },
});