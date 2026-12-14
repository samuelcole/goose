import { defineConfig } from 'vite';

// https://vitejs.dev/config
export default defineConfig({
  build: {
    ssr: true,
    outDir: '.vite/build',
    rollupOptions: {
      input: 'src/siteToolReaderPreload.ts',
      output: {
        format: 'cjs',
        entryFileNames: 'siteToolReaderPreload.js',
      },
      external: ['electron'],
    },
  },
});
