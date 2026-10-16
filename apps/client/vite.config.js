import { defineConfig } from 'vite';
import uni from '@dcloudio/vite-plugin-uni';
import { localWorkbookPlugin } from '../../tools/verification/local-workbook.js';
// The pinned uni plugin is CommonJS; native ESM exposes its factory under default.
const uniPlugin = typeof uni === 'function' ? uni : uni.default;
export default defineConfig({ plugins: [uniPlugin(), localWorkbookPlugin()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true, cors: false,
    fs: { deny: ['**/.private/**', '**/*.xlsx', '**/*.zip', '**/.env*', '**/CLINE.md'] } },
  build: { target: 'es2020' } });