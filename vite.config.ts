import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // UI Kit registers R3F elements by constructor.name.
  build: {
    rolldownOptions: {
      output: {
        keepNames: true,
      },
    },
  },
});
