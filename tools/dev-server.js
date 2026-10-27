import { open, mkdir, lstat, readFile, rm, realpath } from 'node:fs/promises';
import { resolve, dirname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { createDevelopmentBackend, developmentOrigin } from './dev-backend.js';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));

export async function developmentPaths(root = repositoryRoot) {
  const workspace = await realpath(root), directory = resolve(workspace, '.wrangler');
  try { if ((await lstat(directory)).isSymbolicLink()) throw new Error('The development storage directory must not be a link.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(directory, { recursive: true });
  const actualDirectory = await realpath(directory);
  if (!actualDirectory.startsWith(workspace + sep)) throw new Error('Development storage must remain inside the workspace.');
  return { root: workspace, data: resolve(actualDirectory, 'local-billing-v3'), lock: resolve(actualDirectory, 'local-billing-v3.lock') };
}

export async function acquireDevelopmentLock(paths) {
  // Serialize the entire stale-owner check, removal and replacement. A second
  // starter must never unlink a replacement lock created after its PID check.
  const operationPath = paths.lock + '.operation';
  let operation;
  try { operation = await open(operationPath, 'wx'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('A local storage operation is in progress. Retry after it finishes. If it was interrupted, inspect the .lock.operation file and its process before removing that file.');
  }
  try {
    await operation.writeFile(JSON.stringify({ pid: process.pid }));
    try {
      const owner = JSON.parse(await readFile(paths.lock, 'utf8')).pid;
      if (!Number.isSafeInteger(owner) || owner <= 0) throw new Error('The local development lock has an invalid process identity.');
      try { process.kill(owner, 0); }
      catch (error) {
        if (error.code !== 'ESRCH') throw new Error('Stop the local development server before resetting or starting another copy.');
        await rm(paths.lock);
      }
      // A successful PID probe means the previous owner is still running.
      try { await lstat(paths.lock); throw new Error('Stop the local development server before resetting or starting another copy.'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const file = await open(paths.lock, 'wx');
    try { await file.writeFile(JSON.stringify({ pid: process.pid })); } finally { await file.close(); }
    let released = false;
    return async () => { if (!released) { released = true; await rm(paths.lock, { force: true }); } };
  } finally { await operation.close(); await rm(operationPath); }
}

export async function resetDevelopment(root = repositoryRoot) {
  const paths = await developmentPaths(root), release = await acquireDevelopmentLock(paths);
  try {
    if (paths.data !== resolve(dirname(paths.lock), 'local-billing-v3') || !paths.data.startsWith(paths.root + sep)) throw new Error('Unexpected development reset target.');
    try { if ((await lstat(paths.data)).isSymbolicLink()) throw new Error('Refusing to reset linked development storage.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await rm(paths.data, { recursive: true, force: true });
    return paths.data;
  } finally { await release(); }
}

export async function startDevelopment(root = repositoryRoot) {
  const paths = await developmentPaths(root), release = await acquireDevelopmentLock(paths);
  let backend, frontend, closing;
  const close = () => closing ||= (async () => {
    if (frontend && frontend.exitCode === null) frontend.kill();
    await backend?.close(); await release();
  })();
  try {
    backend = await createDevelopmentBackend({ root: paths.root, persistencePath: paths.data });
    frontend = spawn(process.execPath, [resolve(paths.root, 'apps/client/node_modules/@dcloudio/vite-plugin-uni/bin/uni.js')], {
      cwd: resolve(paths.root, 'apps/client'), stdio: 'inherit', windowsHide: true,
      env: { ...process.env, UNI_PLATFORM: 'h5' },
    });
    frontend.once('error', async () => { process.exitCode = 1; await close(); });
    frontend.once('exit', async (code, signal) => { if (!closing) { process.exitCode = code || (signal ? 1 : 0); await close(); } });
    console.log(`Fictional local household: ${developmentOrigin}. Saves persist locally; stop this server before npm run dev:reset.`);
    return { backend, frontend, close };
  } catch (error) { await close(); throw error; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  try {
    if (args.length === 1 && args[0] === '--reset') console.log(`Reset fictional local data: ${await resetDevelopment()}`);
    else if (args.length) throw new Error('Use npm run dev or npm run dev:reset. Alternate hosts and database targets are not accepted.');
    else {
      const server = await startDevelopment();
      for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { server.close().catch(() => { process.exitCode = 1; }); });
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
