import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Local: /api → emulator backend (npm run dev:backend, port 8787). Realtime URL-ஐ backend நேரடியாகத் தரும்.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5181,
    proxy: { "/api": "http://127.0.0.1:8787" },
  },
});
