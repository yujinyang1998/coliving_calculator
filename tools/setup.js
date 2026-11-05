import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, release } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface, emitKeypressEvents } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveBrowserRuntime } from './browser-runtime.js';
import { readSetupEnv, saveSetupEnv, readSetupFirebase, saveSetupFirebase } from './setup-files.js';
import { readSetupTargets, validateSetupFirebase, discoverSetupFirebase, verifySetupAccount, verifySetupCloudflare } from './setup-cloud.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const setupUsage = 'npm run setup [-- --check]. Setup prepares the existing staging and production environments without deployment or household writes. --check inspects local prerequisites only; it does not install, log in, contact services or change files.';
const accounts = [
  { id: 'staging-owner', title: 'Staging owner', environment: 'staging', role: 'owner', prefix: 'COLIVING_STAGING_OWNER' },
  { id: 'staging-resident', title: 'Staging resident', environment: 'staging', role: 'resident', prefix: 'COLIVING_STAGING_RESIDENT' },
  { id: 'production-owner', title: 'Production owner', environment: 'production', role: 'owner', prefix: 'COLIVING_PRODUCTION_OWNER' },
];
const emailValid = value => typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const cancelled = () => Object.assign(Error('Setup cancelled. Completed steps are preserved; run npm run setup to continue.'), { code: 'SETUP_CANCELLED' });

export function parseSetupArguments(args) {
  if (!args.length) return {};
  if (args.length === 1 && args[0] === '--check') return { check: true };
  if (args.length === 1 && args[0] === '--help') return { help: true };
  throw Error(setupUsage);
}

export function resolveSetupImportPath(value, { root = ROOT, home = homedir() } = {}) {
  let name = value.trim();
  if (name.length >= 2 && ['"', "'"].includes(name[0]) && name.at(-1) === name[0]) name = name.slice(1, -1);
  if (name === '~') name = home;
  else if (/^~[\\/]/.test(name)) name = join(home, name.slice(2));
  return resolve(root, name);
}

/** Only local reads: --check must not invoke npm, authentication or a browser. */
export function checkDependencyInstall(directory) {
  try {
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
    const lock = JSON.parse(readFileSync(join(directory, 'package-lock.json'), 'utf8'));
    for (const kind of ['dependencies', 'devDependencies']) {
      const wanted = manifest[kind] || {}, locked = lock.packages?.['']?.[kind] || {};
      if (JSON.stringify(Object.entries(wanted).sort()) !== JSON.stringify(Object.entries(locked).sort())) return { ready: false, reason: 'manifest-lock' };
      for (const [name] of Object.entries(wanted)) {
        const installed = JSON.parse(readFileSync(join(directory, 'node_modules', name, 'package.json'), 'utf8'));
        if (!installed.version || installed.version !== lock.packages?.['node_modules/' + name]?.version) return { ready: false, reason: 'installed-version' };
      }
    }
    const entries = { wrangler: 'bin/wrangler.js', 'firebase-tools': 'lib/bin/firebase.js', playwright: 'cli.js', '@dcloudio/vite-plugin-uni': 'bin/uni.js' };
    for (const [name, entry] of Object.entries(entries)) if ((manifest.dependencies?.[name] || manifest.devDependencies?.[name]) && !existsSync(join(directory, 'node_modules', name, entry))) return { ready: false, reason: 'missing-command' };
    return { ready: true };
  } catch { return { ready: false, reason: 'missing-install' }; }
}

/** Each question owns its readline interface, leaving provider CLI login free
 * to use the terminal. Password characters never reach the output stream. */
export function createSetupPrompts({ input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY || !output.isTTY) throw Error('Run npm run setup in an interactive terminal. Use --check for a non-interactive local check.');
  function hiddenQuestion(label) {
    return new Promise((done, reject) => {
      let value = '', finished = false;
      const previousRaw = Boolean(input.isRaw), segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
      const finish = error => {
        if (finished) return;
        finished = true;
        const answer = value; value = '';
        input.removeListener('keypress', keypress); input.removeListener('end', ended); input.removeListener('error', ended);
        input.setRawMode(previousRaw); input.pause(); output.write('\n');
        if (error) reject(error); else done(answer);
      };
      const ended = () => finish(cancelled());
      const keypress = (text, key = {}) => {
        if (key.ctrl && ['c', 'd'].includes(key.name)) return finish(cancelled());
        if (key.name === 'return' || key.name === 'enter') return finish();
        if (key.name === 'backspace' || text === '\x08' || text === '\x7f') {
          if (key.ctrl) value = value.replace(/\s*\S+\s*$/, '');
          else { const parts = [...segments.segment(value)]; value = parts.length ? value.slice(0, parts.at(-1).index) : ''; }
          return;
        }
        if (key.ctrl && key.name === 'u') { value = ''; return; }
        if (key.ctrl && key.name === 'w') { value = value.replace(/\s*\S+\s*$/, ''); return; }
        // Password input is independent of ANSI redraw support and TERM. Ignore
        // navigation/control sequences rather than storing them as credentials.
        if (!key.ctrl && !key.meta && text && !/[\x00-\x1f\x7f\x1b]/.test(text)) value += text;
      };
      output.write(label + ' ');
      emitKeypressEvents(input); input.setRawMode(true);
      input.on('keypress', keypress); input.once('end', ended); input.once('error', ended); input.resume();
    });
  }
  function question(label, secret = false) {
    if (secret) return hiddenQuestion(label);
    return new Promise((done, reject) => {
      let answered = false;
      const reader = createInterface({ input, output, terminal: true, historySize: 0 });
      reader.on('SIGINT', () => { reader.close(); });
      reader.once('close', () => { if (!answered) reject(cancelled()); });
      reader.question(label + ' ', value => {
        answered = true; reader.close(); done(value);
      });
    });
  }
  return {
    ask: label => question(label),
    password: label => question(label, true),
    async confirm(label, defaultYes = true) {
      while (true) {
        const value = (await question(label + (defaultYes ? ' [Y/n]' : ' [y/N]'))).trim().toLowerCase();
        if (!value) return defaultYes;
        if (['y', 'yes'].includes(value)) return true;
        if (['n', 'no'].includes(value)) return false;
        output.write('Enter y or n.\n');
      }
    },
    async choose(label, choices) {
      output.write(label + '\n');
      choices.forEach((choice, index) => output.write(`  ${index + 1}. ${choice.label}\n`));
      while (true) {
        const index = Number((await question('Choose a number:')).trim()) - 1;
        if (Number.isInteger(index) && index >= 0 && index < choices.length) return choices[index].value;
        output.write('Choose one of the listed numbers.\n');
      }
    },
  };
}

function privateSetupDirectory(root) {
  for (const directory of [join(root, '.private'), join(root, '.private/setup')]) {
    if (existsSync(directory) && (lstatSync(directory).isSymbolicLink() || !lstatSync(directory).isDirectory())) throw Error('Private setup storage must be an ordinary directory inside this workspace.');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  return join(root, '.private/setup');
}

export function createSetupRunner({ root, env = process.env } = {}) {
  return async (kind, args, { cwd = root, interactive = false } = {}) => {
    const entries = { wrangler: 'node_modules/wrangler/bin/wrangler.js', firebase: 'node_modules/firebase-tools/lib/bin/firebase.js', playwright: 'node_modules/playwright/cli.js' };
    const entry = kind === 'npm' ? env.npm_execpath : entries[kind] && resolve(root, entries[kind]);
    if (!entry || !isAbsolute(entry) || !existsSync(entry)) throw Error('The required command is unavailable. Run npm run setup from the checked-out repository using Node.js 24 or newer.');
    const childEnv = { ...env };
    if (kind === 'firebase' || kind === 'wrangler') {
      const directory = privateSetupDirectory(root);
      if (kind === 'firebase') childEnv.FIREBASE_DEBUG_PATH = join(directory, 'firebase-' + randomUUID() + '.log');
      else { childEnv.WRANGLER_LOG_PATH = join(directory, 'wrangler-' + randomUUID() + '.log'); childEnv.WRANGLER_LOG_SANITIZE = 'true'; }
      if (kind === 'firebase') cwd = directory;
    }
    return new Promise((done, reject) => {
      const child = spawn(process.execPath, [entry, ...args], { cwd, env: childEnv, shell: false, windowsHide: true,
        stdio: interactive ? 'inherit' : ['ignore', 'pipe', 'pipe'] });
      let stdout = '', bytes = 0, tooLarge = false;
      const collect = (chunk, save) => { bytes += chunk.length; if (bytes > 4 * 1024 * 1024) { tooLarge = true; child.kill(); } else if (save) stdout += chunk; };
      child.stdout?.on('data', chunk => collect(chunk, true)); child.stderr?.on('data', chunk => collect(chunk, false));
      child.once('error', () => reject(Error('The setup command could not start. Check the local dependency installation.')));
      child.once('close', (status, signal) => {
        if (signal === 'SIGINT' || status === 130) reject(cancelled());
        else if (tooLarge) reject(Error('Setup command output exceeded its safe limit. Private details were suppressed.'));
        else done({ status: Number.isInteger(status) ? status : 1, stdout });
      });
    });
  };
}

export async function probeSetupBrowser(browser) {
  const runtime = createRequire(join(browser.moduleDir, 'package.json'))('playwright');
  const instance = await runtime.chromium.launch({ executablePath: browser.executablePath, headless: true });
  try { const page = await instance.newPage(); await page.setContent('<title>Setup browser check</title>'); if (await page.title() !== 'Setup browser check') throw Error(); }
  finally { await instance.close(); }
}

function releaseReminder(root, log) {
  const plan = join(root, '.private/verification/release-plan.json');
  let note = 'prepare the reviewed release plan and historical evidence separately';
  try {
    if (!existsSync(plan)) note = 'release plan is missing; bring the reviewed historical target and evidence separately';
    else if (!lstatSync(plan).isSymbolicLink()) {
      const value = JSON.parse(readFileSync(plan, 'utf8'));
      const file = typeof value.historicalTarget === 'string' ? resolve(root, value.historicalTarget) : '';
      const child = file && relative(join(root, '.private'), file);
      if (!child || isAbsolute(child) || child === '..' || child.startsWith('..' + sep) || !existsSync(file)) note = 'reviewed historical target is missing or invalid; prepare it separately';
      else note = 'plan and historical target are present; retained evidence and release gates are not verified by setup';
    }
  } catch { note = 'release plan is invalid; prepare the reviewed plan and historical evidence separately'; }
  log('Full staging release: separate step — ' + note + '.');
}

export async function runSetup(options = {}, { root = ROOT, env = process.env, nodeVersion = process.versions.node,
  platform = process.platform, architecture = process.arch, systemRelease = release(),
  prompts, run, log = console.log, fetchImpl = globalThis.fetch, resolveBrowser = resolveBrowserRuntime, launchBrowser = probeSetupBrowser,
  verifyCloudflare = verifySetupCloudflare, discoverFirebase = discoverSetupFirebase, verifyAccount = verifySetupAccount } = {}) {
  root = resolve(root);
  const checks = {}, mark = (id, state) => { checks[id] = state; log(id + ': ' + state); };
  if (!/^\d+\./.test(nodeVersion) || Number(nodeVersion.split('.')[0]) < 24) {
    log('Use Node.js 24 or newer, then run npm run setup.'); return { exitCode: 1, checks: { node: 'missing' } };
  }
  mark('Node.js', 'ready');
  // Playwright's macOS 14 minimum corresponds to Darwin kernel version 23.
  if (platform === 'darwin' && (!Number.isFinite(Number(systemRelease.split('.')[0])) || Number(systemRelease.split('.')[0]) < 23 || !['arm64', 'x64'].includes(architecture))) {
    log('The managed browser requires macOS 14 (Sonoma) or newer on Apple Silicon or Intel. Upgrade macOS before running setup.');
    return { exitCode: 1, checks: { ...checks, macOS: 'unsupported' } };
  }
  let targets;
  try { targets = readSetupTargets(root, env); }
  catch { log('Pinned staging/production configuration is invalid or conflicts with environment overrides.'); return { exitCode: 1, checks }; }
  if (!options.check && !prompts) {
    try { prompts = createSetupPrompts(); }
    catch (error) { log(error.message); return { exitCode: 1, checks }; }
  }
  run ||= createSetupRunner({ root, env });
  try {
    log(options.check ? 'Local-only setup check. No network, installations, login or file changes.' : 'Preparing the existing staging and production environments. No deployment or household writes.');
    for (const [label, directory] of [['Root dependencies', root], ['Client dependencies', join(root, 'apps/client')]]) {
      let status = checkDependencyInstall(directory);
      if (!status.ready && !options.check) {
        log(label + ': installing locked dependencies.');
        const result = await run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: directory });
        if (result.status !== 0) throw Error('Dependency installation failed. Completed configuration is preserved; check npm/network access and rerun setup.');
        status = checkDependencyInstall(directory);
        if (!status.ready) throw Error('Dependency installation did not produce a consistent install. Check package.json and its lockfile before rerunning setup.');
      }
      mark(label, status.ready ? 'ready' : 'missing or inconsistent');
    }
    let browser;
    try { browser = resolveBrowser({ root, env }); } catch { /* Diagnose or repair the installed runtime below. */ }
    if (!browser && !options.check && checks['Root dependencies'] === 'ready' && !env.BILLING_UI_PLAYWRIGHT_DIR) {
      log('Browser runtime: repairing the locked dependency installation.');
      const repaired = await run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: root });
      if (repaired.status === 0) try { browser = resolveBrowser({ root, env }); } catch { /* Keep the browser check nonpassing. */ }
    }
    if (options.check) mark('Browser', browser && existsSync(browser.executablePath) ? 'present (launch not checked)' : 'missing');
    else if (browser) {
      try { await launchBrowser(browser); }
      catch {
        if (env.BILLING_UI_BROWSER_EXECUTABLE || env.BILLING_UI_PLAYWRIGHT_DIR) throw Error('The explicit browser override could not launch. Review its path or remove it and rerun setup.');
        log('Browser: installing the matching Chromium browser.');
        const result = await run('playwright', ['install', 'chromium']);
        if (result.status !== 0) throw Error('Chromium installation failed. Check browser download access and rerun setup.');
        browser = resolveBrowser({ root, env });
        try { await launchBrowser(browser); } catch { throw Error('Chromium could not launch. On Linux, review Playwright system dependencies; setup does not install privileged OS packages.'); }
      }
      mark('Browser', 'ready');
    } else mark('Browser', 'missing');
    const configurations = new Map();
    if (!options.check && checks['Root dependencies'] === 'ready') {
      async function cloudflare() {
        const result = await run('wrangler', ['auth', 'token', '--json']);
        let token; try { token = JSON.parse(result.stdout).token; } catch { /* sanitized below */ }
        if (result.status !== 0 || typeof token !== 'string' || token.length < 10 || /\s/.test(token)) throw Error('Cloudflare authorization unavailable.');
        await verifyCloudflare(targets, { token, fetchImpl });
      }
      try { await cloudflare(); mark('Cloudflare access', 'verified'); }
      catch (error) {
        if (error.code === 'SETUP_CANCELLED') throw error;
        log('Cloudflare access needs browser authorization for the pinned account.');
        await run('wrangler', ['login'], { interactive: true });
        try { await cloudflare(); mark('Cloudflare access', 'verified'); }
        catch (error) { if (error.code === 'SETUP_CANCELLED') throw error; mark('Cloudflare access', 'not verified'); log('Sign in with an account that can access both existing Workers and D1 resources, then rerun setup.'); }
      }
    } else mark('Cloudflare access', options.check ? 'not checked (local-only)' : 'not verified (dependencies missing)');
    let googleLoginAttempted = false;
    for (const target of targets) {
      let existing;
      try { const value = readSetupFirebase(root, target.environment); existing = value && validateSetupFirebase(target, value); } catch { existing = null; }
      let config = existing;
      if (!options.check) {
        try {
          const discover = () => discoverFirebase(target, { run, existing, choose: (choices) => prompts.choose('Choose the ' + target.environment + ' Firebase web app:', choices.map(choice => ({ value: choice.appId, label: choice.displayName + ' (' + choice.appId + ')' }))) });
          try { config = await discover(); }
          catch (error) {
            if (error.code === 'SETUP_CANCELLED') throw error;
            if (!googleLoginAttempted && await prompts.confirm('Open Google authorization to fetch Firebase configuration?', true)) {
              googleLoginAttempted = true;
              await run('firebase', ['login'], { interactive: true });
              config = await discover();
            } else throw error;
          }
        } catch (error) {
          if (error.code === 'SETUP_CANCELLED') throw error;
          if (existing) log(target.environment + ' Firebase: discovery unavailable; retaining the valid existing configuration.');
          else {
            const name = await prompts.ask('Firebase discovery is unavailable. Path to the existing ' + target.environment + ' Firebase JSON (blank to skip):');
            if (name.trim()) {
              try { config = validateSetupFirebase(target, JSON.parse(readFileSync(resolveSetupImportPath(name, { root }), 'utf8'))); }
              catch { log('The imported configuration is unreadable or does not match this environment. Existing files were preserved.'); config = null; }
            }
          }
        }
      }
      if (config) {
        if (!options.check) await saveSetupFirebase(root, target.environment, config);
        configurations.set(target.environment, config);
      }
      mark(target.environment + ' Firebase configuration', config ? 'ready' : 'missing or invalid');
    }
    const staging = {};
    for (const account of accounts) {
      const target = targets.find(value => value.environment === account.environment), config = configurations.get(account.environment);
      const values = readSetupEnv(root).values;
      let credential = { email: values[account.prefix + '_EMAIL'], password: values[account.prefix + '_PASSWORD'] };
      const complete = emailValid(credential.email) && typeof credential.password === 'string' && credential.password.length > 0;
      if (options.check) {
        const sameStagingEmail = account.id === 'staging-resident' && credential.email?.toLowerCase() === values.COLIVING_STAGING_OWNER_EMAIL?.toLowerCase();
        mark(account.title + ' login', complete && !sameStagingEmail ? 'configured (sign-in not checked)' : 'missing or conflicting'); continue;
      }
      if (!config) { mark(account.title + ' login', 'not verified (configuration missing)'); continue; }
      let useSaved = complete && await prompts.confirm('Use the saved ' + account.title.toLowerCase() + ' login?', true);
      while (true) {
        if (!useSaved) {
          const email = (await prompts.ask(account.title + ' email (blank to skip):')).trim();
          if (!email) { mark(account.title + ' login', 'not verified'); break; }
          credential = { email, password: await prompts.password(account.title + ' password:') };
        }
        try {
          if (!emailValid(credential.email) || !credential.password) throw Error();
          const verified = await verifyAccount(target, config, credential, { expectedRole: account.role, fetchImpl });
          if (account.id === 'staging-resident' && staging.owner && (verified.actor === staging.owner.actor || verified.subject === staging.owner.subject || verified.householdId !== staging.owner.householdId)) throw Error();
          if (account.id === 'staging-owner') staging.owner = verified;
          await saveSetupEnv(root, { [account.prefix + '_EMAIL']: credential.email, [account.prefix + '_PASSWORD']: credential.password });
          mark(account.title + ' login', 'verified'); break;
        } catch (error) {
          if (error.code === 'SETUP_CANCELLED') throw error;
          log(account.title + ' could not be verified or saved. Check the login, verified email, environment and intended household role. Existing entries were preserved.');
          if (error.message?.startsWith('This value cannot be represented exactly by the native .env parser.')) log('The supplied value cannot be saved faithfully in .env. Its contents were not written; use a compatible credential from the secure handoff.');
          if (!await prompts.confirm('Enter a replacement ' + account.title.toLowerCase() + ' login?', false)) { mark(account.title + ' login', 'not verified'); break; }
          useSaved = false;
        }
      }
    }
    releaseReminder(root, log);
    const required = ['Root dependencies', 'Client dependencies', 'Browser', ...targets.map(target => target.environment + ' Firebase configuration'), ...accounts.map(account => account.title + ' login')];
    const ready = required.every(id => /^(ready|present|configured|verified)/.test(checks[id] || '')) && (options.check || checks['Cloudflare access'] === 'verified');
    log(ready ? options.check ? 'Local prerequisites are present. Cloud access and app sign-ins were not checked.' : 'Setup prerequisites and read-only account checks passed. Deployment and full release verification remain separate commands.' : 'Setup is incomplete. Completed steps are preserved; rerun npm run setup to continue.');
    return { exitCode: ready ? 0 : 1, checks };
  } catch (error) {
    if (error.code === 'SETUP_CANCELLED') log('Setup cancelled. Completed steps are preserved; rerun npm run setup to continue.');
    else log('Setup stopped. ' + (error.message?.startsWith('Dependency installation') || error.message?.startsWith('Chromium') || error.message?.startsWith('The explicit browser') ? error.message : 'Check configuration, filesystem access and provider authorization, then rerun setup. Existing completed steps are preserved.'));
    return { exitCode: error.code === 'SETUP_CANCELLED' ? 130 : 1, checks };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const options = parseSetupArguments(process.argv.slice(2));
    if (options.help) console.log(setupUsage);
    else process.exitCode = (await runSetup(options)).exitCode;
  } catch { console.error(setupUsage); process.exitCode = 1; }
}
