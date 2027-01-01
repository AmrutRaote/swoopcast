import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'src/renderer',
  resolve: { alias: { '@shared': resolve('src/shared'), '@': resolve('src/renderer/src') } },
  plugins: [react(), tailwindcss()],
  worker: { format: 'es' },
  build: { outDir: resolve('dist'), emptyOutDir: true },
  server: { port: 5173, strictPort: true }
})
