/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    watch: {
      ignored: ['**/android/**', '**/release/**'],
    },
  },
  test: {
    globals: true,
    environment: 'node',
  },
});
