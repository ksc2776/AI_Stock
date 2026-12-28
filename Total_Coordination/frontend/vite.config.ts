import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@contracts': fileURLToPath(new URL('../shared/contracts', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    fs: {
      allow: ['..'],
    },
  },
  build: {
    chunkSizeWarningLimit: 750,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) {
            return undefined;
          }
          const normalized = id.replace(/\\/g, '/');
          if (
            normalized.includes('/node_modules/react/') ||
            normalized.includes('/node_modules/react-dom/') ||
            normalized.includes('/node_modules/scheduler/')
          ) {
            return 'react-vendor';
          }
          if (normalized.includes('/node_modules/three/')) {
            return 'three-core';
          }
          if (
            normalized.includes('/node_modules/@react-three/') ||
            normalized.includes('/node_modules/three-stdlib/') ||
            normalized.includes('/node_modules/react-reconciler/') ||
            normalized.includes('/node_modules/maath/') ||
            normalized.includes('/node_modules/troika-')
          ) {
            return 'r3f-vendor';
          }
          if (
            normalized.includes('/node_modules/@supabase/') ||
            normalized.includes('/node_modules/zod/') ||
            normalized.includes('/node_modules/zustand/') ||
            normalized.includes('/node_modules/lucide-react/')
          ) {
            return 'app-vendor';
          }
          return undefined;
        },
      },
    },
  },
});
