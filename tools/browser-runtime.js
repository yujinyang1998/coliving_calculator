import { createRequire } from 'node:module';
import { readFileSync, realpathSync } from 'node:fs';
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
    let packagePath = join(moduleDir, 'package.json');
    if (env.BILLING_UI_PLAYWRIGHT_DIR) {
      // An explicit anchor may be the package itself or contain its own
      // node_modules. Neither form may silently fall back to NODE_PATH.
      const anchor = JSON.parse(readFileSync(packagePath, 'utf8'));
      if (anchor.name !== 'playwright') packagePath = join(moduleDir, 'node_modules/playwright/package.json');
    } else {
      moduleDir = dirname(realpathSync(packagePath));
    }
    if (JSON.parse(readFileSync(packagePath, 'utf8')).name !== 'playwright') throw Error();
    const runtime = createRequire(packagePath)(dirname(realpathSync(packagePath)));
    if (typeof runtime.chromium?.executablePath !== 'function') throw Error();
    const executablePath = overriddenExecutable || runtime.chromium.executablePath();
    if (typeof executablePath !== 'string' || !executablePath) throw Error();
    return { moduleDir, executablePath: resolve(root, executablePath) };
  } catch {
    if (allowMissing) return { moduleDir, executablePath: overriddenExecutable };
    throw Error('Playwright or its Chromium configuration is unavailable. Run npm run setup, or review BILLING_UI_PLAYWRIGHT_DIR.');
  }
}
