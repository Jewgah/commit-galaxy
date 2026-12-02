import { defineConfig } from 'vite';

export default defineConfig({ base: '/commit-galaxy/', build: { target: 'es2022', chunkSizeWarningLimit: 900 } });
