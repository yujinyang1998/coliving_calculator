import test from 'node:test';
import assert from 'node:assert/strict';
import { hostedProxyEnvironment, hostedBrowserProxy } from '../tools/verification/hosted-proxy.js';

const system = (https = '1', http = '1') => `<dictionary> {
  HTTPEnable : ${http}
  HTTPProxy : proxy-http.example.invalid
  HTTPPort : 8080
  HTTPSEnable : ${https}
  HTTPSProxy : proxy-https.example.invalid
  HTTPSPort : 8443
  SOCKSEnable : 1
  SOCKSProxy : private-socks.example.invalid
  SOCKSPort : 1080
}`;

test('macOS static HTTPS and HTTP proxies become task-scoped child environment without mutating input',()=>{
  const original=Object.freeze({NO_PROXY:'.internal.example.invalid'});let calls=0;
  const result=hostedProxyEnvironment(original,{platform:'darwin',execFile(command,args,options){calls++;
    assert.equal(command,'/usr/sbin/scutil');assert.deepEqual(args,['--proxy']);assert.equal(options.timeout,1000);
    assert.deepEqual(options.stdio,['ignore','pipe','ignore']);return system();}});
  assert.equal(calls,1);assert.equal(result.HTTPS_PROXY,'http://proxy-https.example.invalid:8443');
  assert.equal(result.HTTP_PROXY,'http://proxy-http.example.invalid:8080');assert.equal(result.NODE_USE_ENV_PROXY,'1');
  assert.equal(result.COLIVING_HOSTED_PROXY_SOURCE,'macos-system');assert.equal(original.HTTPS_PROXY,undefined);
  assert.equal(result.NO_PROXY,'.internal.example.invalid,localhost,127.0.0.1,::1');assert.equal(result.no_proxy,result.NO_PROXY);
});

test('explicit environment proxies win without consulting system settings, with lowercase Node precedence',()=>{
  const env={HTTPS_PROXY:'https://upper.example.invalid:8080',https_proxy:'http://lower.example.invalid:8081',
    no_proxy:'.lower.example.invalid',NO_PROXY:'.upper.example.invalid'};
  const result=hostedProxyEnvironment(env,{platform:'darwin',execFile(){assert.fail('Explicit proxy must bypass OS discovery');}});
  assert.equal(result.COLIVING_HOSTED_PROXY_SOURCE,'environment');assert.equal(result.HTTPS_PROXY,env.HTTPS_PROXY);
  assert.equal(result.https_proxy,env.https_proxy);assert.equal(result.NODE_USE_ENV_PROXY,'1');
  assert.equal(hostedBrowserProxy(result).server,'http://lower.example.invalid:8081');
  assert.equal(hostedBrowserProxy(result).bypass,'.lower.example.invalid,localhost,127.0.0.1,::1');
});

test('HTTP proxy fallback and inherited system provenance remain usable without repeated host discovery',()=>{
  const result=hostedProxyEnvironment({},{platform:'darwin',execFile:()=>system('0','1')});
  assert.equal(result.HTTPS_PROXY,result.HTTP_PROXY);assert.equal(result.HTTPS_PROXY,'http://proxy-http.example.invalid:8080');
  const inherited=hostedProxyEnvironment(result,{platform:'darwin',execFile(){assert.fail('Inherited proxy must be reused');}});
  assert.equal(inherited.COLIVING_HOSTED_PROXY_SOURCE,'macos-system');assert.equal(inherited.NO_PROXY,result.NO_PROXY);
  const explicitHttp=hostedProxyEnvironment({http_proxy:'http://explicit.example.invalid:9080'},{platform:'linux'});
  assert.equal(explicitHttp.HTTPS_PROXY,'http://explicit.example.invalid:9080');
});

test('explicit opt-out prevents OS discovery and is never overwritten',()=>{
  const result=hostedProxyEnvironment({NODE_USE_ENV_PROXY:'0'},{platform:'darwin',execFile(){assert.fail('Opt-out must not read OS settings');}});
  assert.equal(result.COLIVING_HOSTED_PROXY_SOURCE,'none');assert.equal(result.NODE_USE_ENV_PROXY,'0');
  assert.equal(hostedBrowserProxy(result),undefined);
  const explicit=hostedProxyEnvironment({NODE_USE_ENV_PROXY:'0',HTTPS_PROXY:'http://explicit.example.invalid:9080'},{platform:'darwin'});
  assert.equal(explicit.NODE_USE_ENV_PROXY,'0');assert.equal(explicit.COLIVING_HOSTED_PROXY_SOURCE,'environment');
});

test('PAC-only, SOCKS-only and unsupported environment schemes fail closed without exposing settings',()=>{
  for(const native of ['ProxyAutoConfigEnable : 1\nProxyAutoConfigURLString : https://private.example.invalid/secret','SOCKSEnable : 1\nSOCKSProxy : private.example.invalid'])
    assert.throws(()=>hostedProxyEnvironment({},{platform:'darwin',execFile:()=>native}),{code:'HOSTED_PROXY_UNSUPPORTED',message:'HOSTED_PROXY_UNSUPPORTED'});
  for(const value of ['socks5://private-user:private-password@private.example.invalid:1080','https://private.example.invalid/path?token=private-secret']) {
    assert.throws(()=>hostedProxyEnvironment({HTTPS_PROXY:value},{platform:'linux'}),error=>{
      assert.match(error.code,/^HOSTED_PROXY_(UNSUPPORTED|CONFIG_INVALID)$/);assert.equal(error.message,error.code);assert.equal(error.cause,undefined);return true;
    });
  }
});

test('native failures and invalid static values retain only fixed error codes',()=>{
  assert.throws(()=>hostedProxyEnvironment({},{platform:'darwin',execFile(){throw Object.assign(Error('private-native-output'),{stdout:'private-user:private-password',stderr:'private-secret'});}}),
    {code:'HOSTED_PROXY_DISCOVERY_FAILED',message:'HOSTED_PROXY_DISCOVERY_FAILED'});
  for(const native of ['HTTPSEnable : 1\nHTTPSProxy : private-user@private-host\nHTTPSPort : 8443','HTTPSEnable : 1\nHTTPSProxy : private-host\nHTTPSPort : 99999'])
    assert.throws(()=>hostedProxyEnvironment({},{platform:'darwin',execFile:()=>native}),{code:'HOSTED_PROXY_CONFIG_INVALID',message:'HOSTED_PROXY_CONFIG_INVALID'});
});

test('browser options separate private credentials from the proxy server and preserve comma bypass patterns',()=>{
  const options=hostedBrowserProxy({HTTPS_PROXY:'http://private%20user:private%3Apassword@proxy.example.invalid:8080',NO_PROXY:'*.internal.example.invalid,127.0.0.1'});
  assert.deepEqual(options,{server:'http://proxy.example.invalid:8080',username:'private user',password:'private:password',
    bypass:'*.internal.example.invalid,127.0.0.1,localhost,::1'});
  assert.equal(hostedBrowserProxy({}),undefined);
});

test('direct non-macOS and macOS without enabled proxies remain direct without changing power or network settings',()=>{
  const direct=hostedProxyEnvironment({PATH:'private-path'},{platform:'linux',execFile(){assert.fail('Non-Mac must not run scutil');}});
  assert.deepEqual(direct,{PATH:'private-path',COLIVING_HOSTED_PROXY_SOURCE:'none'});
  assert.deepEqual(hostedProxyEnvironment({},{platform:'darwin',execFile:()=>system('0','0').replace('SOCKSEnable : 1','SOCKSEnable : 0')}),
    {COLIVING_HOSTED_PROXY_SOURCE:'none'});
});
