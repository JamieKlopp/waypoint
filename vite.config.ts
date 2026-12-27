import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const apiTarget = `http://127.0.0.1:${process.env.WOODSTACK_API_PORT ?? process.env.WAYPOINT_API_PORT ?? '3001'}`

export default defineConfig({
  root: 'src/client',
  // Relative asset URLs plus a server-injected <base href> let one build run under any base path.
  base: './',
  plugins: [react()],
  build: {
    outDir: '../../dist/public',
    emptyOutDir: true,
    assetsDir: 'assets',
    sourcemap: false,
    target: 'es2022',
    chunkSizeWarningLimit: 700,
  },
  server: {
    port: Number(process.env.WOODSTACK_DEV_PORT ?? process.env.WAYPOINT_DEV_PORT ?? 5173),
    proxy: {
      // Anchored so the client module api.ts is not sent to the API.
      '^/api/': { target: apiTarget, changeOrigin: false },
      '^/files/': { target: apiTarget, changeOrigin: false },
      '^/login$': { target: apiTarget, changeOrigin: false },
      '^/logout$': { target: apiTarget, changeOrigin: false },
      '^/healthz$': { target: apiTarget, changeOrigin: false },
    },
  },
})
