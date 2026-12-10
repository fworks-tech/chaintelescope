import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
      "/scans": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
      "/auth": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
      "/newsletter": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
      "/paper": {
        target: "http://localhost:3000",
        changeOrigin: true,
        // `/paper` is both an SPA route and the API prefix: document
        // requests (refresh/deep link) must serve the app, JSON calls proxy.
        bypass(req) {
          return req.headers.accept?.includes("text/html")
            ? "/index.html"
            : undefined;
        },
      },
    },
  },
});
