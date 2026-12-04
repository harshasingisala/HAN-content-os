import { defineConfig } from 'vite'

export default defineConfig({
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
