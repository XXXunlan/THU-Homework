import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {chromium} from 'playwright-core';
import auth from '../extension/tyche-auth.js';
const {isTycheChallenge}=auth;

const origin='http://166.111.236.164:6080';
test('OJ 只匹配固定服务器、端口、路径及 Basic 认证域，拒绝代理和第三方子请求',()=>{
  const d={url:origin+'/tyche/',statusCode:401,scheme:'basic',isProxy:false,
    challenger:{host:'166.111.236.164',port:6080},tabId:5,frameId:0,type:'main_frame',realm:'Input password'};
  assert.ok(isTycheChallenge(d));
  assert.ok(isTycheChallenge({...d,type:'xmlhttprequest',initiator:origin}));
  for(const patch of [{isProxy:true},{frameId:1},{tabId:-1},{scheme:'digest'},{realm:'Other'},{statusCode:407},
    {challenger:{host:'other.test',port:6080}},{challenger:{...d.challenger,port:80}},
    {url:origin+'/tyche/../other'},{url:origin+'/tyche2/'},{url:'http://166.111.236.164:6081/tyche/'},
    {url:'http://other.test/tyche/'},{type:'script',initiator:'http://other.test'}]) {
    assert.equal(isTycheChallenge({...d,...patch}),false);
  }
});

test('隔离 Edge MV3 在后台响应 Basic 首次认证、登录失效和错误凭据',{timeout:45000},async t=>{
  let expected='first';
  let shell=false;
  const hits=[];
  const server=http.createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(shell && req.url==='/tyche/') {
      res.writeHead(200,{'Content-Type':'text/html'}).end(
        '<title>Tyche</title><script>fetch("login-form").then(r=>r.ok?r.text():"").then(html=>document.body.innerHTML=html)</script><body></body>');
      return;
    }
    if(req.url!==(shell?'/tyche/login-form':'/tyche/')) {res.writeHead(404).end();return;}
    const header=req.headers.authorization;
    const ok=header==='Basic '+Buffer.from('cs:'+expected).toString('base64');
    hits.push(ok?'ok':header?'denied':'anonymous');
    if(hits.length>3) {res.writeHead(429).end();return;}
    if(!ok) {
      res.writeHead(401,{'WWW-Authenticate':'Basic realm="Input password"'}).end();
      return;
    }
    res.writeHead(200,{'Content-Type':'text/html'}).end('<title>Tyche</title><form id="login_form">Student sign in</form>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const local='http://127.0.0.1:'+server.address().port;
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tyche-mv3-'));
  let context;
  t.after(async()=>{
    await context?.close();
    server.closeAllConnections();
    server.close();
    await fs.rm(dir,{recursive:true,force:true});
  });
  const source=await fs.readFile(new URL('../extension/tyche-auth.js',import.meta.url),'utf8');
  assert.ok(source.includes(origin));
  await fs.writeFile(path.join(dir,'tyche-auth.js'),source.replace(origin,local));
  await fs.writeFile(path.join(dir,'manifest.json'),JSON.stringify({
    manifest_version:3,name:'Tyche loopback only',version:'1.0',
    permissions:['webRequest','webRequestAuthProvider','storage'],
    host_permissions:['http://127.0.0.1/*'],
    background:{service_worker:'worker.js'}
  }));
  await fs.writeFile(path.join(dir,'worker.js'),[
    "importScripts('tyche-service.js','tyche-auth.js');",
    'globalThis.calls=0;',
    'const rawFetch=globalThis.fetch;',
    'globalThis.fetch=(...args)=>{globalThis.calls++;return rawFetch(...args)};'
  ].join('\n'));

  await fs.copyFile('extension/tyche-service.js',path.join(dir,'tyche-service.js'));
  async function start() {
    context=await chromium.launchPersistentContext('',{channel:'msedge',headless:true,
      args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
    return context.serviceWorkers()[0]??await context.waitForEvent('serviceworker',{timeout:6000});
  }
  let worker=await start();
  async function run(fixture,success=true) {
    hits.length=0;
    const before=await worker.evaluate(()=>globalThis.calls);
    const pagePromise=context.waitForEvent('page',{timeout:5000});
    await fs.writeFile(path.join(dir,'tyche.local.json'),JSON.stringify({username:'cs',password:fixture}));
    await worker.evaluate(url=>chrome.tabs.create({url,active:false}),local+'/tyche/#!html/Login.html');
    const page=await pagePromise;
    if(success) await page.locator('#login_form').waitFor({timeout:4500});
    else {
      await page.waitForLoadState('domcontentloaded',{timeout:4500});
      assert.equal(await page.locator('#login_form').count(),0);
    }
    const sent=await worker.evaluate(()=>globalThis.calls)-before;
    t.diagnostic('wire='+hits.join(',')+' provider='+sent);
    await page.close();
    return sent;
  }
  assert.equal(await run('first'),1);
  assert.deepEqual(hits,['anonymous','ok']);
  assert.equal(await run('first'),0);
  assert.deepEqual(hits,['ok']);

  // The cached credentials are no longer valid, the provider has current ones.
  expected='renewed';
  assert.equal(await run('renewed'),1);
  assert.deepEqual(hits,['denied','ok']);

  await context.close();
  worker=await start();
  assert.equal(await run('renewed'),1);
  assert.deepEqual(hits,['anonymous','ok']);
  expected='unavailable';
  assert.equal(await run('stale',false),1);
  assert.deepEqual(hits,['denied','denied']);

  // A cached app shell may be visible before authentication of the form request.
  await context.close();
  shell=true;
  worker=await start();
  assert.equal(await run('unavailable'),1);
  assert.deepEqual(hits,['anonymous','ok']);
});
