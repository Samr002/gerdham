import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  build: { rollupOptions: { output: { manualChunks: (id: string) => (id.includes("node_modules/livekit-client") || id.includes("node_modules/@livekit") ? "livekit" : id.includes("node_modules/react") || id.includes("node_modules/scheduler") ? "vendor" : undefined) } } },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:8080" } } });
