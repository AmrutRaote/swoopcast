import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'electron-vite'

const shared = { '@shared': resolve('src/shared') }

export default defineConfig({
  main: {
    resolve: { alias: shared },
    // Both ship prebuilt .node binaries that have to stay on disk as they are.
    build: { rollupOptions: { external: ['koffi', 'uiohook-napi'] } }
  },
  preload: {
    resolve: { alias: shared },
    // Sandboxed preloads can't be ES modules.
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: {
    resolve: { alias: { ...shared, '@': resolve('src/renderer/src') } },
    plugins: [react(), tailwindcss()],
    worker: { format: 'es' }
  }
})
