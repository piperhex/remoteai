import { defineConfig } from 'vite';
import base from './vite.config';

// Avoid hot reload during native menu tracking and screenshot capture.
export default defineConfig({ ...base, server: { ...base.server, hmr: false, watch: null } });
