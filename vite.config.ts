import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    proxy: { '/api/integrations': 'http://127.0.0.1:8787', '/api/assets': 'http://127.0.0.1:8787' },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/@supabase/')) return 'supabase'
          if (id.includes('/node_modules/@js-temporal/') || id.includes('/node_modules/jsbi/')) return 'calendar-time'
        },
      },
    },
  },
})
