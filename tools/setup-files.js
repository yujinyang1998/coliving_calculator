import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as util from 'node:util';

const managedKeys = new Set(['COLIVING_STAGING_OWNER_EMAIL', 'COLIVING_STAGING_OWNER_PASSWORD',
  'COLIVING_STAGING_RESIDENT_EMAIL', 'COLIVING_STAGING_RESIDENT_PASSWORD',
  'COLIVING_PRODUCTION_OWNER_EMAIL', 'COLIVING_PRODUCTION_OWNER_PASSWORD']);

function setupPath(root, name) {
  root = realpathSync(resolve(root));
  const file = resolve(root, name), child = relative(root, file);
  if (!child || isAbsolute(child) || child === '..' || child.startsWith('..' + sep)) throw Error('Setup files must remain inside the workspace.');
  let current = root;
  for (const part of child.split(sep)) {
    current = join(current, part);
    let stat;
    try { stat = lstatSync(current); }
    catch (error) { if (error.code === 'ENOENT') break; throw Error('Setup could not inspect its local files.'); }
    if (stat.isSymbolicLink()) throw Error('Setup refuses linked configuration files or directories.');
    if (current !== file && !stat.isDirectory() || current === file && !stat.isFile()) throw Error('Setup configuration paths must contain regular files and directories.');
  }
  return file;
}

function sourceFile(root, name) {
  const file = setupPath(root, name);
  try { return readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw Error('Setup could not read its local configuration.'); }
}

export function readSetupEnv(root) {
  const source = sourceFile(root, '.env') ?? '';
  try { return { source, values: util.parseEnv(source) }; }
  catch { throw Error('The existing .env file could not be read. Review its formatting before setup.'); }
}

function firebaseName(environment) {
  if (!['staging', 'production'].includes(environment)) throw Error('Choose staging or production for Firebase setup.');
  return `.private/firebase/firebase-${environment}.json`;
}

export function readSetupFirebase(root, environment) {
  const source = sourceFile(root, firebaseName(environment));
  if (source === null) return null;
  try { return JSON.parse(source); }
  catch { throw Error('The existing Firebase configuration could not be read. Review or import a valid JSON file.'); }
}

function encodedEnvValue(value) {
  if (typeof value !== 'string' || !value || value.includes('\0')) throw Error('Enter a nonempty value that can be saved in .env.');
  // Node's native parser does not use JSON string escaping. Choose a delimiter
  // only after proving it preserves the exact supplied value, including slashes.
  for (const candidate of [`'${value}'`, `"${value}"`, `\`${value}\``, value]) {
    try { if (util.parseEnv('VALUE=' + candidate).VALUE === value) return candidate; }
    catch { /* Try another native dotenv representation without exposing input. */ }
  }
  throw Error('This value cannot be represented exactly by the native .env parser. Keep the existing file and provide a compatible value through the secure handoff.');
}

function updatedEnv(source, updates) {
  if (!updates || typeof updates !== 'object' || Array.isArray(updates) || Object.keys(updates).some(key => !managedKeys.has(key))) {
    throw Error('Setup can update only its six supported account entries.');
  }
  const encoded = Object.fromEntries(Object.entries(updates).map(([key, value]) => [key, encodedEnvValue(value)]));
  const lines = source.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g)?.filter(Boolean) || [];
  const newline = source.includes('\r\n') ? '\r\n' : '\n', result = [], found = new Set();
  for (let index = 0; index < lines.length; index++) {
    const initial = lines[index], first = initial.replace(/(?:\r\n|\n|\r)$/, '');
    const match = first.match(/^([ \t]*(?:export[ \t]+)?)([A-Za-z_][A-Za-z0-9_]*)([ \t]*=[ \t]*)(.*)$/);
    if (!match) { result.push(initial); continue; }
    const key = match[2], raw = match[4], quote = ['"', "'", '`'].includes(raw[0]) ? raw[0] : null;
    let block = initial, last = first, tail = '', close = -1;
    if (quote) {
      close = raw.indexOf(quote, 1);
      if (close >= 0) tail = raw.slice(close + 1);
      else {
        while (++index < lines.length) {
          block += lines[index]; last = lines[index].replace(/(?:\r\n|\n|\r)$/, '');
          close = last.indexOf(quote);
          if (close >= 0) { tail = last.slice(close + 1); break; }
        }
        if (close < 0) throw Error('The existing .env has an unfinished quoted value. Review its formatting before setup.');
      }
    } else tail = raw.match(/[ \t]*#.*$/)?.[0] || '';
    if (!(key in encoded)) { result.push(block); continue; }
    found.add(key);
    const ending = block.match(/(?:\r\n|\n|\r)$/)?.[0] || '';
    result.push(match[1] + key + match[3] + encoded[key] + tail + ending);
  }
  let next = result.join('');
  for (const [key, value] of Object.entries(encoded)) if (!found.has(key)) {
    if (next && !/[\r\n]$/.test(next)) next += newline;
    next += key + '=' + value + newline;
  }
  let before, after;
  try { before = util.parseEnv(source); after = util.parseEnv(next); }
  catch { throw Error('Setup could not preserve the .env format. The existing file was kept.'); }
  if (Object.entries(updates).some(([key, value]) => after[key] !== value)
    || Object.entries(before).some(([key, value]) => !(key in updates) && after[key] !== value)) {
    throw Error('Setup could not preserve the .env values exactly. The existing file was kept.');
  }
  return next;
}

async function writeAtomic(root, name, content, expected) {
  const file = setupPath(root, name);
  let temporary;
  try {
    const parent = dirname(file), workspace = realpathSync(resolve(root));
    let current = workspace;
    for (const segment of relative(workspace, parent).split(sep).filter(Boolean)) {
      current = join(current, segment);
      await mkdir(current, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      setupPath(root, relative(workspace, current) + sep + '.setup-path-check');
    }
    setupPath(root, name);
    temporary = file + '.setup-' + randomUUID() + '.tmp';
    const handle = await open(temporary, 'wx', 0o600);
    try { await handle.writeFile(content, 'utf8'); await handle.sync(); } finally { await handle.close(); }
    setupPath(root, name);
    let currentSource;
    try { currentSource = await readFile(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; currentSource = null; }
    if (currentSource !== expected) throw Error();
    await rename(temporary, file);
  } catch {
    throw Error('Setup configuration could not be saved. The existing file was kept; check access or concurrent edits and retry.');
  } finally { if (temporary) await rm(temporary, { force: true }).catch(() => {}); }
}

export async function saveSetupEnv(root, updates) {
  const existing = sourceFile(root, '.env'), next = updatedEnv(existing ?? '', updates);
  if (Object.keys(updates).length === 0) return;
  if (next !== existing) await writeAtomic(root, '.env', next, existing);
}

export async function saveSetupFirebase(root, environment, value) {
  const name = firebaseName(environment), existing = sourceFile(root, name);
  let content;
  try { if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(); content = JSON.stringify(value, null, 2) + '\n'; }
  catch { throw Error('Firebase configuration could not be saved. Provide a valid JSON object.'); }
  if (content !== existing) await writeAtomic(root, name, content, existing);
}
