import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const apiPort = process.env.AGENT_PM_API_PORT || process.env.PORT || '3200';
const apiTarget = process.env.VITE_API_TARGET || `http://127.0.0.1:${apiPort}`;
const webPort = Number.parseInt(process.env.VITE_PORT || '5173', 10) || 5173;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: webPort,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
      '/mcp': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
});
