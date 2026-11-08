import { execFileSync } from 'node:child_process';

const loopback = ['localhost', '127.0.0.1', '::1'];
const failure = code => Object.assign(new Error(code), { code });
const present = value => typeof value === 'string' && value.trim() !== '';
const first = (...values) => values.find(present);
const proxyValues = env => ({
  http: first(env.http_proxy, env.HTTP_PROXY),
  https: first(env.https_proxy, env.HTTPS_PROXY),
  all: first(env.all_proxy, env.ALL_PROXY),
});

// Proxy values stay in memory. Never attach source values or native command
// errors as error causes: they may contain credentials or local addresses.
function proxyUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) throw failure('HOSTED_PROXY_UNSUPPORTED');
    if (!url.hostname || url.search || url.hash || url.pathname !== '/') throw failure('HOSTED_PROXY_CONFIG_INVALID');
    return url;
  } catch (error) {
    throw failure(error?.code === 'HOSTED_PROXY_UNSUPPORTED' ? error.code : 'HOSTED_PROXY_CONFIG_INVALID');
  }
}

function bypassHosts(env) {
  const original = first(env.no_proxy, env.NO_PROXY) || '';
  return [...new Set([...original.split(',').map(value => value.trim()).filter(Boolean), ...loopback])];
}

function systemProxy(source, prefix) {
  const host = source.get(`${prefix}Proxy`), port = Number(source.get(`${prefix}Port`));
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-zA-Z0-9.:[\]-]+$/.test(host))
    throw failure('HOSTED_PROXY_CONFIG_INVALID');
  const name = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return proxyUrl(`http://${name}:${port}`).origin;
}

/** Resolve the existing host proxy for this run only. The caller passes this
 * environment to supervised children; no persistent host settings are changed. */
export function hostedProxyEnvironment(env, { platform = process.platform, execFile = execFileSync } = {}) {
  const output = { ...env }, explicit = proxyValues(output);
  let http = explicit.http, https = explicit.https, source = 'none';
  if (http || https || explicit.all) {
    for (const value of [http, https, explicit.all].filter(Boolean)) proxyUrl(value);
    http ||= https || explicit.all; https ||= explicit.http || explicit.all;
    source = ['environment', 'macos-system'].includes(env.COLIVING_HOSTED_PROXY_SOURCE) ? env.COLIVING_HOSTED_PROXY_SOURCE : 'environment';
  } else if (env.NODE_USE_ENV_PROXY !== '0' && platform === 'darwin') {
    let native;
    try {
      native = execFile('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8', timeout: 1000,
        maxBuffer: 32768, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { throw failure('HOSTED_PROXY_DISCOVERY_FAILED'); }
    const settings = new Map();
    for (const line of String(native).split(/\r?\n/)) {
      const match = /^\s*([A-Za-z][A-Za-z0-9_]*)\s*:\s*(.*?)\s*$/.exec(line);
      if (match) settings.set(match[1], match[2]);
    }
    const systemHttp = settings.get('HTTPEnable') === '1' ? systemProxy(settings, 'HTTP') : undefined;
    const systemHttps = settings.get('HTTPSEnable') === '1' ? systemProxy(settings, 'HTTPS') : undefined;
    https = systemHttps || systemHttp; http = systemHttp || systemHttps;
    if (!https && ['ProxyAutoConfigEnable', 'ProxyAutoDiscoveryEnable', 'SOCKSEnable'].some(key => settings.get(key) === '1'))
      throw failure('HOSTED_PROXY_UNSUPPORTED');
    if (https) source = 'macos-system';
  }
  if (http || https) {
    if (!present(output.HTTP_PROXY)) output.HTTP_PROXY = http;
    if (!present(output.HTTPS_PROXY)) output.HTTPS_PROXY = https;
    if (output.NODE_USE_ENV_PROXY !== '0') output.NODE_USE_ENV_PROXY = '1';
    const bypass = bypassHosts(output).join(',');
    output.NO_PROXY = bypass; output.no_proxy = bypass;
  }
  output.COLIVING_HOSTED_PROXY_SOURCE = source;
  return output;
}

/** Playwright expects comma-separated bypass patterns, including in its
 * APIRequestContext. URL credentials become private options, never log fields. */
export function hostedBrowserProxy(env) {
  const explicit = proxyValues(env), selected = explicit.https || explicit.http || explicit.all;
  if (!selected) return undefined;
  const url = proxyUrl(selected), result = { server: url.origin, bypass: bypassHosts(env).join(',') };
  try {
    if (url.username) result.username = decodeURIComponent(url.username);
    if (url.password) result.password = decodeURIComponent(url.password);
  } catch { throw failure('HOSTED_PROXY_CONFIG_INVALID'); }
  return result;
}
