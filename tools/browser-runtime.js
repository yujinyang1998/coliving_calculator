import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));

/** Resolve the repository's pinned Playwright and matching Chromium. Discovery
 * does not require the browser binary to exist: setup uses its expected path to
 * decide whether installation is needed. Pure report helpers may also import
 * before Playwright is installed by requesting allowMissing. */
export function resolveBrowserRuntime({ root = repositoryRoot, env = process.env, allowMissing = false } = {}) {
  root = resolve(root);
  let moduleDir = resolve(root, env.BILLING_UI_PLAYWRIGHT_DIR || 'node_modules/playwright');
  const overriddenExecutable = env.BILLING_UI_BROWSER_EXECUTABLE ? resolve(root, env.BILLING_UI_BROWSER_EXECUTABLE) : '';
  try {
    let runtime;
    if (env.BILLING_UI_PLAYWRIGHT_DIR) {
      runtime = createRequire(join(moduleDir, 'package.json'))('playwright');
    } else {
      const require = createRequire(resolve(root, 'apps/client/package.json'));
      moduleDir = dirname(require.resolve('playwright/package.json'));
      runtime = require('playwright');
    }
    if (typeof runtime.chromium?.executablePath !== 'function') throw Error();
    const executablePath = overriddenExecutable || runtime.chromium.executablePath();
    if (typeof executablePath !== 'string' || !executablePath) throw Error();
    return { moduleDir, executablePath: resolve(root, executablePath) };
  } catch {
    if (allowMissing) return { moduleDir, executablePath: overriddenExecutable };
    throw Error('Playwright or its Chromium configuration is unavailable. Run npm run setup, or review BILLING_UI_PLAYWRIGHT_DIR.');
  }
}
