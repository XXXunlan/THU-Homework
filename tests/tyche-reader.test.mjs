import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';

test('全新 Edge 配置保存 OJ 设置、恢复登录、逐题核对、课程去重和异常处理',{timeout:50000},async t=>{
  const tasks=['作业一','作业二','特殊练习','选拔考试','作业三'].map((title,i)=>({tid:i+1,title}));
  let login=0,expired=true,mode='ok',challenges=0;
  const unexpected=[];
  const digest=s=>createHash('sha1').update(s).digest('hex');
  const server=http.createServer(async(req,res)=>{
    const u=new URL(req.url,'http://localhost');
    const p=u.pathname;
    const json=data=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(data));
    if(p==='/favicon.ico') return res.writeHead(404).end();
    if(req.headers.authorization!=='Basic '+Buffer.from('cs:outer-fixture').toString('base64')) {
      challenges++;
      return res.writeHead(401,{'WWW-Authenticate':'Basic realm="Input password"'}).end();
    }
    if(p==='/tyche/') return res.writeHead(200,{'Content-Type':'text/html'}).end('<title>Tyche</title>');
    if(p.endsWith('/UserFetchSetting')) return json(expired?{status:'login'}:{status:'success',user:{username:'student-x'}});
    if(p.endsWith('/GetToken')) return json({token:'test-challenge',vcode:mode==='captcha'});
    if(p.endsWith('/Login')) {
      login++;
      let data='';
      for await(const chunk of req) data+=chunk;
      const form=new URLSearchParams(data);
      const match=form.get('username')==='student-x' && form.get('token')==='test-challenge' &&
        form.get('password')===digest(digest('inner-fixture')+'test-challenge');
      if(!match || mode==='rejected') return json({status:'fail',returnFailString:'password_mismatch'});
      expired=false;
      return json({status:'success'});
    }
    if(p.endsWith('/GroupList')) return json({groupList:[{gid:7,name:'程序设计基础'}]});
    if(p.endsWith('/ShowGroup') && u.searchParams.get('gid')==='7') {
      return json({status:'success',group:{gid:7,name:'测试-程序设计基础',tasks}});
    }
    const tid=Number(u.searchParams.get('tid'));
    if(tid===4) unexpected.push('exam');
    if(p.endsWith('/ShowTask')) return json({status:'success',task:{...tasks[tid-1],gid:7,
      endTime:'2026-01-31T15:59:00',description:tid===3?'不计入总分':'',
      problems:[1,2].map(pid=>({id:{pid},title:'题目'+pid}))}});
    if(p.endsWith('/ProblemStatus')) {
      if(mode==='partial' && tid===2) return json({status:'fail'});
      const list=[{pid:1,result:2,score:100}];
      if(tid===1) list.push({pid:2,result:2,score:100});
      if(tid===2) list.push({pid:2,result:3,score:80});
      return json({status:'success',statusList:list});
    }
    unexpected.push(p);
    return res.writeHead(404).end();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tyche-student-'));
  let ctx;
  t.after(async()=>{
    await ctx?.close();
    server.closeAllConnections();server.close();
    await fs.rm(dir,{recursive:true,force:true});
  });
  await fs.cp('extension',dir,{recursive:true,filter:f=>!f.includes('.local.')});
  for(const name of ['manifest.json','tyche-reader.js','tyche-service.js','tyche-auth.js','worker.js']) {
    const file=path.join(dir,name);
    const code=(await fs.readFile(file,'utf8'))
      .replaceAll('166.111.236.164','127.0.0.1').replaceAll(':6080',':'+server.address().port)
      .replace('async function schedule(first=false) {','async function schedule(first=false) {return;')
      .replace('function connectBridge(reset = false) {','function connectBridge(reset = false) {return;');
    await fs.writeFile(file,code);
  }
  ctx=await chromium.launchPersistentContext('',{channel:'msedge',headless:true,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
  const sw=ctx.serviceWorkers()[0]??await ctx.waitForEvent('serviceworker',{timeout:7000});
  await sw.evaluate(async()=>{
    const rawReport={at:Date.now(),ms:1,results:{
      learn:{status:'ok',coverage:[],items:['作业一','作业二','大作业'].map((title,i)=>({
        title,course:'程序设计基础',courseId:'course',sourceId:String(i),key:'wl:'+i,url:'https://example.test',due:null
      }))},rain:{status:'ok',coverage:[],items:[]}}};
    await chrome.storage.local.set({rawReport,report:rawReport,exclusionRules:[
      {id:'user-rule',enabled:true,platform:'rain',course:'例课',matchType:'exact',pattern:'作业'}
    ]});
  });
  const page=await ctx.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(sw.url().replace('worker.js','index.html'));
  await page.click('#oj-open');
  assert.match(await page.innerText('#oj-dialog'),/固定用户名 cs/);
  await page.fill('#oj-outer','outer-fixture');
  await page.fill('#oj-user','student-x');
  await page.fill('#oj-password','inner-fixture');
  await page.check('#oj-weekly');
  await page.click('#oj-save');
  await page.waitForSelector('#oj-dialog',{state:'hidden'});
  const run=async()=>{
    await page.click('#oj-check');
    await page.waitForFunction(()=>!document.querySelector('#oj-check').disabled);
    return page.evaluate(async()=> (await chrome.storage.local.get('report')).report);
  };
  const report=await run();
  const oj=report.results.oj;
  assert.equal(oj.status,'ok',JSON.stringify(oj.issues));
  assert.equal(challenges,1);
  assert.equal(login,1);
  assert.deepEqual(oj.skipped,['选拔考试']);
  assert.deepEqual(oj.practice.map(x=>x.title),['特殊练习']);
  assert.equal(oj.items.length,1);
  assert.equal(oj.items[0].due,'2026-01-31T23:59:00+08:00');
  assert.equal(oj.items[0].passed,1);
  assert.equal(oj.verified.length,1);
  const packed=await sw.evaluate(async()=>compact((await chrome.storage.local.get('report')).report));
  assert.equal(packed.results.oj.completed.length,1);
  assert.equal(packed.results.oj.completed[0].wlKey,oj.verified[0].key);
  assert.equal(packed.results.learn.items[0].ojCourseId,oj.gid);
  assert.equal(packed.results.oj.items.length,1);
  assert.doesNotMatch(JSON.stringify(packed),/problems|ojUrl|fixture|student-x/);
  assert.deepEqual(report.results.learn.items.map(x=>x.title),['作业二','大作业']);
  assert.equal(report.results.learn.items[0].passed,1);
  assert.doesNotMatch(JSON.stringify(report),/fixture|student-x|test-challenge/);
  const migrated=await sw.evaluate(async()=> (await loadRules()).map(r=>r.id));
  assert.deepEqual(migrated,['user-rule','builtin-oj-ungraded']);
  await sw.evaluate(async()=>{await saveRules((await loadRules()).slice(0,1))});
  assert.deepEqual(await sw.evaluate(async()=> (await loadRules()).map(r=>r.id)),['user-rule']);
  assert.equal(await sw.evaluate(async()=>JSON.stringify(await chrome.storage.local.get(null)).includes('inner-fixture')),false);
  assert.deepEqual(await sw.evaluate(()=>[Tyche.isSaturday(Date.parse('2026-12-25T16:00Z')),
    Tyche.isSaturday(Date.parse('2026-12-26T16:00Z'))]),[true,false]);
  mode='partial';
  assert.equal((await run()).results.oj.status,'partial');
  assert.equal(login,1);
  expired=true;
  mode='captcha';
  assert.match((await run()).results.oj.issues[0].error,/验证码/);
  assert.equal(login,1);
  mode='rejected';
  assert.match((await run()).results.oj.issues[0].error,/密码错误/);
  assert.equal(login,2);
  assert.deepEqual(unexpected,[]);
  await page.click('#oj-open');
  await page.check('#oj-clear-outer');
  await page.check('#oj-clear-student');
  await page.click('#oj-save');
  await page.waitForSelector('#oj-dialog',{state:'hidden'});
  assert.deepEqual(await sw.evaluate(()=>Tyche.status()),{hasOuter:false,hasStudent:false,weekly:false,gid:''});
});
