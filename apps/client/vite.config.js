import { defineConfig } from 'vite';
import uni from '@dcloudio/vite-plugin-uni';
import { resolve } from 'node:path';
const uniPlugin = typeof uni === 'function' ? uni : uni.default;
// Fictional identities are reachable only in Vite's serve graph. Builds always
// resolve the genuine Firebase implementation, including development-mode builds.
const localIdentity = () => ({ name: 'fictional-local-identity', apply: 'serve', enforce: 'pre',
  resolveId(source, importer) {
    if (!importer?.replaceAll('\\', '/').includes('/apps/client/src/')) return;
    if (source.endsWith('/firebase-auth.js')) return resolve(import.meta.dirname, 'src/development-auth.js');
    if (source.endsWith('/PasswordLogin.vue')) return resolve(import.meta.dirname, 'src/DevelopmentLogin.vue');
  },
});
export default defineConfig({ plugins: [localIdentity(), uniPlugin()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true, cors: false,
    proxy: { '/api': { target: 'http://127.0.0.1:5184', changeOrigin: false },
      '/__dev': { target: 'http://127.0.0.1:5184', changeOrigin: false } },
    fs: { deny: ['**/.private/**', '**/*.xlsx', '**/*.zip', '**/.env*', '**/CLINE.md'] } },
  build: { target: 'es2020' } });
