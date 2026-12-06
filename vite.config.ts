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
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            {
              name: 'rapier',
              priority: 30,
              test: (id: string) =>
                id.includes('@dimforge/rapier3d-compat') || id.includes('@react-three/rapier'),
            },
            {
              name: 'three',
              priority: 20,
              test: (id: string) =>
                id.includes('/node_modules/three/') || id.includes('/node_modules/three-stdlib/'),
            },
            {
              name: 'r3f',
              priority: 10,
              test: (id: string) =>
                id.includes('/node_modules/react/') ||
                id.includes('/node_modules/react-dom/') ||
                id.includes('@react-three/fiber') ||
                id.includes('@react-three/drei') ||
                id.includes('@react-three/uikit'),
            },
          ],
        },
      },
    },
  },
  resolve: {
    dedupe: ['react', 'react-dom', 'three', '@react-three/fiber', '@react-three/rapier', '@dimforge/rapier3d-compat'],
  },
});
