import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

const unavailable = fileURLToPath(new URL('./src/stubs/unavailable.js', import.meta.url))

export default defineConfig({
  plugins: [react()],
  resolve: {
    // optional jsPDF extras the app never uses (see src/stubs/unavailable.js)
    alias: { html2canvas: unavailable, dompurify: unavailable, canvg: unavailable },
  },
  build: {
    rollupOptions: {
      output: {
        // stable vendor chunks cache well between releases
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          icons: ['lucide-react'],
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    watch: {
      usePolling: true
    }
  }
})
