import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';

const learn='https://learn.tsinghua.edu.cn', rain='https://pro.yuketang.cn';
const home='/f/wlxt/index/course/student/';
const hw='/b/wlxt/kczy/zy/student/zyListWj';
const fixtureCopy = {recursive:true,filter:file=>!path.basename(file).includes('.local.')};

test('Edge MV3 真实后台任务、模拟两个站点、部分失败与缓存', {timeout:45000}, async t=>{
  const extension = await fs.mkdtemp(path.join(os.tmpdir(),'thu-hw-test-'));
  await fs.cp('extension',extension,fixtureCopy);
  const worker = path.join(extension,'worker.js');
  // Wait until the network fixtures are installed before creating any tabs.
  await fs.writeFile(worker,(await fs.readFile(worker,'utf8')).replace('async function execute(forceOJ=false) {',
    'async function execute(forceOJ=false) { while (!globalThis.fixturesReady) await sleep(100);')
    // Edge opens extension-created tabs before Playwright attaches its routes.
    .replace('url:sites[site]});', 'url:"about:blank"}); await sleep(300); await chrome.tabs.update(tab.id,{url:sites[site]});'));
  const ctx=await chromium.launchPersistentContext('',{channel:'msedge',headless:true,
    args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
  t.after(async()=>{await ctx.close(); await fs.rm(extension,{recursive:true,force:true})});
  let mode='ok';
  const unexpected=[], offsets=[];
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
  const root=sw.url().replace(/worker.js$/,'');
  await ctx.route('**/*', async route=>{
    const req=route.request();
    const {origin,pathname:p,searchParams:q}=new URL(req.url());
    const json=data=>route.fulfill({json:data});
    const html=body=>route.fulfill({contentType:'text/html',body});
    if(req.url().startsWith(root)) return route.continue();
    if(origin===learn) {
      if(p==='/') return html('<script>setTimeout(()=>location.replace("'+home+'"),1200)</script>');
      if(p===home) return html('<input name="_csrf" value="fixture"><a href="'+home+'allcourse">全部课程内容</a>');
      if(q.get('_csrf')!=='fixture') return route.abort();
      if(p.endsWith('/getCurrentAndNextSemester')) return json({result:{id:'2026-2027-1'}});
      if(p.endsWith('/loadCourseBySemesterId/2026-2027-1/zh')) return json({resultList:[
        {wlkcid:'c1',kcm:'经济学原理(1)',wjzys:3},{wlkcid:'c2',kcm:'数学',wjzys:0}]});
      if(p===hw && req.method()==='POST') {
        const form=JSON.parse(new URLSearchParams(req.postData()).get('aoData'));
        const offset=form.find(x=>x.name==='iDisplayStart').value;
        offsets.push(offset);
        return json({object:{iTotalRecords:3,aaData:offset===0 || mode==='broken'?[
          {zyid:'a',bt:'期中考试查卷',jzsj:'2020-01-01 12:00'},
          {zyid:'b',xszyid:'xs_b',bt:'逾期正式作业',jzsj:'2020-01-02 12:00',nr:Buffer.from('<p>说明</p>').toString('base64')}
        ]:[{zyid:'c',bt:'<img src=x onerror=alert(1)>'}]}});
      }
    }
    if(origin===rain) {
      if(p==='/v2/web/index') return html('<h1>我听的课</h1>');
      if(p.endsWith('/courses/list') && q.get('identity')==='2') {
        if(mode==='expired') return json({errcode:401000});
        return json({errcode:0,data:{list:[
          {name:'同名班',classroom_id:1,university_id:2,sku_id:8},
          {name:'同名班',classroom_id:2,university_id:2},
          {name:'归档',classroom_id:3,is_archive:1}
        ]}});
      }
      if(p.endsWith('/classrooms/1')) return json({errcode:0,data:{user_role:5,sku_id:8}});
      if(p.endsWith('/classrooms/2')) return json({errcode:0,data:{user_role:5,sku_id:7}});
      if(p.endsWith('/classroom/2/7/todo_list/')) return json({success:false,error_code:1});
      if(p.endsWith('/logs/learn/2')) return json({errcode:0,data:{has_more:false,activities:[
        {id:6,type:20},{id:7,type:19,title:'部分作答',content:{leaf_type_id:9,leaf_id:11}}]}});
      if(p.endsWith('/get_exercise_list/9/')) return json({success:true,data:{
        answer_count:2,problems:[{user:{status:4}},{user:{status:0}}]}});
      if(p.endsWith('/classroom/1/8/todo_list/')) return json({success:true,data:{total:3,result:
        q.get('page')==='2'?[{id:4,leaf_id:444,type:6,name:'作业',deadline:1797177600}]:
          [{id:1,type:8,name:'课堂'},{id:2,type:5,name:'考试'}]}});
    }
    if(p!=='/favicon.ico') unexpected.push(p);
    return route.abort();
  });
  const ui=await ctx.newPage();
  await ui.goto(root+'index.html');
  const refresh=async()=>{
    await ui.locator('#refresh').click({timeout:12000});
    await ui.waitForFunction(()=>!document.querySelector('#refresh').disabled,null,{timeout:12000});
    return ui.evaluate(()=>chrome.storage.local.get(null));
  };
  await sw.evaluate(()=>{globalThis.fixturesReady=true});
  await ui.waitForFunction(()=>!document.querySelector('#save').disabled,null,{timeout:7500}).catch(async e=>{
    console.log(ctx.pages().map(p=>p.url()),unexpected,offsets,await sw.evaluate(async()=>[
      typeof running,await chrome.storage.local.get(null),await chrome.tabs.query({}).then(xs=>xs.map(x=>[x.id,x.status]))]));
    throw e;
  });
  const first=await ui.evaluate(()=>chrome.storage.local.get(null));
  const {learn:L,rain:R}=first.report.results;
  assert.equal(L.status,'ok',JSON.stringify(L));
  assert.equal(R.status,'ok',JSON.stringify(R));
  assert.deepEqual(offsets.slice(-2),[0,2]);
  assert.equal(L.excluded.length,1);
  assert.equal(L.items[0].description,'说明');
  assert.equal(L.items[0].submitId,'xs_b');
  assert.equal(L.items[0].url,'https://learn.tsinghua.edu.cn/f/wlxt/kczy/zy/student/tijiao?wlkcid=c1&xszyid=xs_b');
  assert.equal(L.items[1].due,null);
  assert.equal(L.items[1].submitId,undefined);
  assert.equal(L.items[1].url,'https://learn.tsinghua.edu.cn/f/wlxt/kczy/zy/student/beforePageList?wlkcid=c1');
  assert.deepEqual(R.items.map(x=>x.key),['yk:1:作业','yk:2:部分作答']);
  assert.equal(R.items[0].submitId,'444');
  assert.equal(R.items[0].url,'https://pro.yuketang.cn/ai-workspace/lms-graph/1/exercise/444?is_chapter=1');
  assert.equal(R.items[1].submitId,'11');
  assert.equal(R.items[1].url,'https://pro.yuketang.cn/ai-workspace/lms-graph/2/exercise/11?is_chapter=1');
  assert.match(R.coverage[1].fallback,/全部待办.*错误 1/);
  assert.equal(R.items[0].due,'2026-12-14T00:00:00+08:00');
  assert.equal(await ui.locator('#items a').count(),4);
  assert.equal(await ui.locator('img').count(),0);
  assert.ok(await ui.evaluate(async()=>!!(await chrome.alarms.get('daily'))));
  // Keep the isolated test entirely offline, including automatic sync.
  await sw.evaluate(()=>{
    globalThis.messages=[];
    chrome.runtime.sendNativeMessage=async(host,request)=>{
      globalThis.messages.push({host,...request});
      return {mode:request.mode,create:1,update:0,verified:request.mode==='preview'?0:1,
        completed:0,same:0,review:0,skipped:[],fingerprint:'mock',
        rows:[{action:'create',name:'课｜作业',deadline:'未注明'}]};
    };
  });
  assert.equal(await ui.locator('#auto').isDisabled(),true);
  await ui.locator('#preview').click();
  await ui.locator('#sync').click({timeout:4000});
  await ui.waitForFunction(()=>document.querySelector('#outcome').textContent.includes('已核验 1'),null,{timeout:4000});
  await ui.locator('#auto').check();
  const messages=await sw.evaluate(()=>globalThis.messages);
  assert.deepEqual(messages.map(m=>m.mode),['preview','sync']);
  assert.equal(messages[1].proof,'mock');
  assert.equal(messages[0].host,'cn.thu.homework.todoist');
  assert.deepEqual(Object.keys(messages[0].report.results.learn.items[0]).sort(),
    ['course','courseId','due','key','sourceId','submitId','title']);
  assert.deepEqual(Object.keys(messages[0].report.results.learn.items[1]).sort(),
    ['course','courseId','due','key','sourceId','title']);
  mode='broken';
  const partial=await refresh();
  assert.equal(partial.report.results.learn.status,'partial');
  assert.equal(partial.good.learn.at,first.good.learn.at);
  assert.equal(partial.report.results.rain.status,'ok');
  await ui.waitForFunction(async()=> (await chrome.storage.local.get('todo')).todo?.mode==='auto' &&
    !(await chrome.storage.local.get('todo')).todo?.busy,null,{timeout:4000});
  assert.equal(await sw.evaluate(()=>globalThis.messages.at(-1).report.results.learn.status),'partial');
  await ui.locator('#auto').uncheck();
  mode='expired';
  const failed=await refresh();
  assert.equal(failed.report.results.rain.status,'error');
  assert.equal(failed.report.results.learn.status,'ok');
  assert.equal(failed.good.rain.at,partial.good.rain.at);
  assert.deepEqual(await sw.evaluate(()=>globalThis.messages.map(m=>m.mode)),['preview','sync','auto','index']);
  assert.deepEqual(unexpected,[]);
});

test('排除规则管理、快捷忽略同系列/单项/整课、折叠展示、角标与清理、JSON导入导出', {timeout:45000}, async t => {
  const extension = await fs.mkdtemp(path.join(os.tmpdir(), 'thu-hw-rules-test-'));
  await fs.cp('extension', extension, fixtureCopy);
  const worker = path.join(extension, 'worker.js');
  await fs.writeFile(worker, (await fs.readFile(worker, 'utf8'))
    .replace('async function execute(forceOJ=false) {', 'async function execute(forceOJ=false) { while (!globalThis.fixturesReady) await sleep(100);')
    .replace('url:sites[site]});', 'url:"about:blank"}); await sleep(300); await chrome.tabs.update(tab.id,{url:sites[site]});'));

  const ctx = await chromium.launchPersistentContext('', {
    channel: 'msedge',
    headless: true,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension]
  });
  t.after(async () => { await ctx.close(); await fs.rm(extension, { recursive: true, force: true }); });

  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
  const root = sw.url().replace(/worker.js$/, '');
  await ctx.route('**/*', async route => {
    const req = route.request();
    const { origin, pathname: p, searchParams: q } = new URL(req.url());
    const json = data => route.fulfill({ json: data });
    const html = body => route.fulfill({ contentType: 'text/html', body });
    if (req.url().startsWith(root)) return route.continue();
    if (origin === learn) {
      if (p === '/') return html('<script>location.replace("' + home + '")</script>');
      if (p === home) return html('<input name="_csrf" value="f"><a href="' + home + 'allcourse">全部课程内容</a>');
      if (p.endsWith('/getCurrentAndNextSemester')) return json({ result: { id: '2026-2027-1' } });
      if (p.endsWith('/loadCourseBySemesterId/2026-2027-1/zh')) return json({ resultList: [
        { wlkcid: 'c1', kcm: '经济学原理(1)', wjzys: 2 },
        { wlkcid: 'c2', kcm: '线性代数', wjzys: 3 }
      ] });
      if (p === hw && req.method() === 'POST') {
        const form = JSON.parse(new URLSearchParams(req.postData()).get('aoData'));
        const cid = form.find(x => x.name === 'wlkcid').value;
        if (cid === 'c1') {
          return json({ object: { iTotalRecords: 2, aaData: [
            { zyid: 'e1', bt: '期中考试查卷报名', jzsj: '2026-11-01 12:00' },
            { zyid: 'e2', bt: '经济学大作业', jzsj: '2026-12-28 23:59' }
          ] } });
        }
        return json({ object: { iTotalRecords: 3, aaData: [
          { zyid: 'l1', bt: '第1次随堂测验', jzsj: '2026-12-23 12:00' },
          { zyid: 'l2', bt: '第2次随堂测验', jzsj: '2026-12-24 12:00' },
          { zyid: 'l3', bt: '期末复习题', jzsj: '2026-12-30 23:59' }
        ] } });
      }
    }
    if (origin === rain) {
      if (p === '/v2/web/index') return html('<h1>我听的课</h1>');
      if (p.endsWith('/courses/list')) return json({ errcode: 0, data: { list: [
        { name: '体育(1)', classroom_id: 10, university_id: 2, sku_id: 20 }
      ] } });
      if (p.endsWith('/classrooms/10')) return json({ errcode: 0, data: { user_role: 5, sku_id: 20 } });
      if (p.endsWith('/classroom/10/20/todo_list/')) return json({ success: true, data: { total: 2, result: [
        { id: 101, type: 6, name: '2026-10-15 跑步打卡', deadline: 1797177600 },
        { id: 102, type: 6, name: '2026-10-22 跑步打卡', deadline: 1797782400 }
      ] } });
    }
    return route.abort();
  });

  await sw.evaluate(() => {
    globalThis.nativeCalls = [];
    chrome.runtime.sendNativeMessage = async (host, request) => {
      globalThis.nativeCalls.push({ host, ...request });
      if (request.mode === 'cleanup') {
        const count = (request.report.results.learn?.items?.length || 0) + (request.report.results.rain?.items?.length || 0);
        return { mode: 'cleanup', deleted: count, notFound: 0, review: 0, verified: count, rows: [] };
      }
      return { mode: request.mode, create: 0, update: 0, verified: 0, completed: 0, same: 0, review: 0, skipped: [], fingerprint: 'fp', rows: [] };
    };
  });

  const ui = await ctx.newPage();
  await ui.goto(root + 'index.html');
  await sw.evaluate(() => { globalThis.fixturesReady = true; });
  await ui.waitForFunction(() => document.querySelectorAll('#items article').length === 6, null, { timeout: 10000 });

  // 1. 默认迁移规则生效：7 项原始作业中排除 1 项查卷报名，显示 6 项，角标为 6，排除区默认折叠，排除规则面板位于作业列表之前
  assert.ok(await ui.evaluate(() =>
    !!(document.querySelector('#rules-section').compareDocumentPosition(document.querySelector('#items')) & Node.DOCUMENT_POSITION_FOLLOWING)
  ));
  assert.equal(await ui.locator('#items a').count(), 6);
  assert.equal(await ui.locator('#excluded-section').isVisible(), true);
  assert.equal(await ui.locator('#excluded-section').evaluate(el => el.open), false);
  assert.match(await ui.locator('#excluded-summary').textContent(), /1 项/);
  assert.equal(await sw.evaluate(() => chrome.action.getBadgeText({})), '6');

  // 2. 停用默认规则后，查卷报名恢复至清单且角标变为 7；再重新启用恢复为 6
  const defaultToggle = ui.locator('#rules-list .rule-row input[type="checkbox"]').first();
  await defaultToggle.uncheck();
  await ui.waitForFunction(() => document.querySelectorAll('#items article').length === 7, null, { timeout: 5000 });
  assert.equal(await sw.evaluate(() => chrome.action.getBadgeText({})), '7');
  await defaultToggle.check();
  await ui.waitForFunction(() => document.querySelectorAll('#items article').length === 6, null, { timeout: 5000 });
  assert.equal(await sw.evaluate(() => chrome.action.getBadgeText({})), '6');

  // 3. 快捷操作「忽略同系列」：自动识别序号并在确认前展示 2 项匹配，默认不清理 Todoist
  const seriesItem = ui.locator('#items article', { hasText: '第1次随堂测验' });
  await seriesItem.locator('button[data-quick="series"]').click();
  await ui.waitForFunction(() => document.querySelector('#rule-dialog').open);
  assert.equal(await ui.locator('#rule-match-type').inputValue(), 'regex');
  assert.equal(await ui.locator('#rule-cleanup').isChecked(), false);
  assert.equal(await ui.locator('#rule-preview-list .preview-item').count(), 2);
  await ui.locator('#rule-submit').click();
  await ui.waitForFunction(() => document.querySelectorAll('#items article').length === 4, null, { timeout: 5000 });
  assert.equal(await sw.evaluate(() => chrome.action.getBadgeText({})), '4');
  assert.equal(await sw.evaluate(() => globalThis.nativeCalls.filter(c => c.mode !== 'index').length), 0);

  // 4. 快捷操作「忽略单项作业」并勾选「同时清理 Todoist 未完成任务」
  const singleItem = ui.locator('#items article', { hasText: '期末复习题' });
  await singleItem.locator('button[data-quick="single"]').click();
  await ui.waitForFunction(() => document.querySelector('#rule-dialog').open);
  assert.equal(await ui.locator('#rule-cleanup').isChecked(), false);
  await ui.locator('#rule-cleanup').check();
  await ui.locator('#rule-submit').click();
  await ui.waitForFunction(() => document.querySelectorAll('#items article').length === 3, null, { timeout: 5000 });
  assert.match(await ui.locator('#rules-status').textContent(), /已清理 1 条未完成任务/);
  const cleanupCall = await sw.evaluate(() => globalThis.nativeCalls.at(-1));
  assert.equal(cleanupCall.mode, 'cleanup');
  assert.deepEqual(cleanupCall.report.results.learn.items.map(i => i.title), ['期末复习题']);

  // 5. 快捷操作「忽略整门课程」：排除体育(1)全部 2 项
  const courseItem = ui.locator('#items article', { hasText: '2026-10-15 跑步打卡' });
  await courseItem.locator('button[data-quick="course"]').click();
  await ui.waitForFunction(() => document.querySelector('#rule-dialog').open);
  assert.equal(await ui.locator('#rule-pattern').inputValue(), '');
  assert.equal(await ui.locator('#rule-preview-list .preview-item').count(), 2);
  await ui.locator('#rule-submit').click();
  await ui.waitForFunction(() => document.querySelectorAll('#items article').length === 1, null, { timeout: 5000 });
  assert.equal(await sw.evaluate(() => chrome.action.getBadgeText({})), '1');

  // 6. Todoist 预览仅发送剩余 1 项未排除作业
  await ui.locator('#preview').click();
  await ui.waitForFunction(() => document.querySelector('#outcome').textContent.startsWith('预览 ·'), null, { timeout: 5000 });
  const previewCall = await sw.evaluate(() => globalThis.nativeCalls.at(-1));
  assert.equal(previewCall.mode, 'preview');
  assert.deepEqual(previewCall.report.results.learn.items.map(i => i.title), ['经济学大作业']);
  assert.deepEqual(previewCall.report.results.rain.items, []);

  // 7. 设置页手动编辑与删除规则
  await ui.locator('#rules-list .rule-row', { hasText: '期末复习题' }).locator('button', { hasText: '编辑' }).click();
  await ui.waitForFunction(() => document.querySelector('#rule-dialog').open);
  await ui.locator('#rule-pattern').fill('不存在的标题');
  await ui.locator('#rule-submit').click();
  await ui.waitForFunction(() => document.querySelectorAll('#items article').length === 2, null, { timeout: 5000 });
  await ui.locator('#rules-list .rule-row', { hasText: '不存在的标题' }).locator('button', { hasText: '删除' }).click();
  await ui.waitForFunction(() => document.querySelectorAll('#rules-list .rule-row').length === 4, null, { timeout: 5000 });

  // 8. 非法 JSON 导入报错且不破坏现有规则
  await ui.locator('#import-rules-file').setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{bad', 'utf8')
  });
  await ui.waitForFunction(() => document.querySelector('#rules-status').textContent.includes('导入失败'), null, { timeout: 5000 });
  assert.equal(await ui.locator('#rules-list .rule-row').count(), 4);

  // 9. JSON 覆盖导入与合并导入 + 导出校验 + 折叠区停用恢复 + 刷新持久化
  const importPayload = JSON.stringify({
    version: 1,
    rules: [
      { id: 'imp-1', enabled: true, platform: 'rain', course: '体育(1)', matchType: 'contains', pattern: '跑步' }
    ]
  });
  await ui.locator('#import-rules-file').setInputFiles({
    name: 'rules.json',
    mimeType: 'application/json',
    buffer: Buffer.from(importPayload, 'utf8')
  });
  await ui.waitForFunction(() => document.querySelector('#import-dialog').open);
  await ui.locator('#import-replace').click();
  await ui.waitForFunction(() => document.querySelectorAll('#rules-list .rule-row').length === 1, null, { timeout: 5000 });
  assert.equal(await ui.locator('#items a').count(), 5);

  // 合并导入不重复已有规则并新增一条规则
  const mergePayload = JSON.stringify([
    { platform: 'rain', course: '体育(1)', matchType: 'contains', pattern: '跑步' },
    { platform: 'learn', course: '经济学原理(1)', matchType: 'exact', pattern: '期中考试查卷报名' }
  ]);
  await ui.locator('#import-rules-file').setInputFiles({
    name: 'merge.json',
    mimeType: 'application/json',
    buffer: Buffer.from(mergePayload, 'utf8')
  });
  await ui.waitForFunction(() => document.querySelector('#import-dialog').open);
  await ui.locator('#import-merge').click();
  await ui.waitForFunction(() => document.querySelectorAll('#rules-list .rule-row').length === 2, null, { timeout: 5000 });
  assert.equal(await ui.locator('#items a').count(), 4);

  // 导出规则按钮可用且输出合法 JSON
  await ui.locator('#export-rules').click();
  assert.match(await ui.locator('#rules-status').textContent(), /已导出 2 条规则/);

  // 展开折叠区，停用对应规则恢复其中 1 项
  await ui.locator('#excluded-summary').click();
  await ui.locator('#excluded-items article', { hasText: '期中考试查卷报名' }).locator('button', { hasText: '停用对应规则' }).click();
  await ui.waitForFunction(() => document.querySelectorAll('#items article').length === 5, null, { timeout: 5000 });

  // 手动刷新仍沿用持久化规则
  await ui.locator('#refresh').click();
  await ui.waitForFunction(() => !document.querySelector('#refresh').disabled, null, { timeout: 10000 });
  assert.equal(await ui.locator('#items a').count(), 5);
  assert.equal(await sw.evaluate(() => chrome.action.getBadgeText({})), '5');
  assert.match(await ui.locator('#excluded-summary').textContent(), /2 项/);
  assert.equal(await ui.locator('img').count(), 0);
});

test('直连 Todoist API 模式：验证 Token、私人项目新建与选择、预览/同步/自动同步/清理及断开清除', { timeout: 45000 }, async t => {
  const extension = await fs.mkdtemp(path.join(os.tmpdir(), 'thu-hw-direct-test-'));
  await fs.cp('extension', extension, fixtureCopy);
  const worker = path.join(extension, 'worker.js');
  await fs.writeFile(worker, (await fs.readFile(worker, 'utf8'))
    .replace('async function execute(forceOJ=false) {', 'async function execute(forceOJ=false) { while (!globalThis.fixturesReady) await sleep(100);')
    .replace('url:sites[site]});', 'url:"about:blank"}); await sleep(300); await chrome.tabs.update(tab.id,{url:sites[site]});'));

  const ctx = await chromium.launchPersistentContext('', {
    channel: 'msedge',
    headless: true,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension]
  });
  t.after(async () => { await ctx.close(); await fs.rm(extension, { recursive: true, force: true }); });

  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
  const root = sw.url().replace(/worker.js$/, '');

  const VALID_TOKEN = 'direct_api_token_abcdef1234';
  const todoistState = {
    projects: [
      { id: 'inbx', name: 'Inbox', is_shared: false, is_archived: false, is_deleted: false, inbox_project: true, created_at: '2026-01-01T00:00:00Z' },
      { id: 'sh1', name: '团队共享', is_shared: true, is_archived: false, is_deleted: false, created_at: '2026-01-01T00:00:00Z' },
      { id: 'pr1', name: '私人备忘', is_shared: false, is_archived: false, is_deleted: false, created_at: '2026-01-01T00:00:00Z' }
    ],
    open: [],
    closed: [],
    posts: 0,
    deletes: 0,
    projSeq: 0
  };

  await ctx.route('**/*', async route => {
    const req = route.request();
    const { origin, pathname: p, searchParams: q } = new URL(req.url());
    const json = (data, status = 200) => route.fulfill({ status, json: data });
    const html = body => route.fulfill({ contentType: 'text/html', body });
    if (req.url().startsWith(root)) return route.continue();

    if (origin === learn) {
      if (p === '/') return html('<script>location.replace("' + home + '")</script>');
      if (p === home) return html('<input name="_csrf" value="fix"><a href="' + home + 'allcourse">课程</a>');
      if (q.get('_csrf') !== 'fix') return route.abort();
      if (p.endsWith('/getCurrentAndNextSemester')) return json({ result: { id: '2026-2027-1' } });
      if (p.endsWith('/loadCourseBySemesterId/2026-2027-1/zh')) {
        return json({ resultList: [{ wlkcid: 'c1', kcm: '线性代数', wjzys: 2 }] });
      }
      if (p === hw && req.method() === 'POST') {
        return json({
          object: {
            iTotalRecords: 2,
            aaData: [
              { zyid: 'w1', bt: '第一次作业', jzsj: '2027-01-15 23:59' },
              { zyid: 'w2', bt: '通知确认', jzsj: '2027-01-16 23:59' }
            ]
          }
        });
      }
    }

    if (origin === rain) {
      if (p === '/v2/web/index') return html('<h1>我听的课</h1>');
      if (p.endsWith('/courses/list')) {
        return json({ errcode: 0, data: { list: [{ name: '英语', classroom_id: 9, university_id: 2, sku_id: 5 }] } });
      }
      if (p.endsWith('/classrooms/9')) return json({ errcode: 0, data: { user_role: 5, sku_id: 5 } });
      if (p.endsWith('/classroom/9/5/todo_list/')) return json({ success: true, data: { total: 0, result: [] } });
    }

    if (origin === 'https://api.todoist.com' && p.startsWith('/api/v1/')) {
      const auth = req.headers()['authorization'];
      if (auth !== 'Bearer ' + VALID_TOKEN) return json({ error: 'unauthorized' }, 401);
      const apiPath = p.slice('/api/v1/'.length);
      const method = req.method();

      if (apiPath === 'projects' && method === 'GET') {
        return json({ results: todoistState.projects, next_cursor: null });
      }
      if (apiPath === 'projects' && method === 'POST') {
        const body = req.postDataJSON();
        const created = {
          id: 'myproj' + (++todoistState.projSeq),
          name: body.name,
          is_shared: false,
          is_archived: false,
          is_deleted: false,
          created_at: '2026-10-01T00:00:00Z'
        };
        todoistState.projects.push(created);
        return json(created);
      }
      if (apiPath.startsWith('projects/') && method === 'GET') {
        const pid = apiPath.slice('projects/'.length);
        const found = todoistState.projects.find(x => x.id === pid);
        return found ? json(found) : json({}, 404);
      }
      if (apiPath === 'tasks' && method === 'GET') {
        const pid = q.get('project_id');
        return json({ results: todoistState.open.filter(x => x.project_id === pid), next_cursor: null });
      }
      if (apiPath === 'tasks/completed/by_completion_date' && method === 'GET') {
        const pid = q.get('project_id');
        return json({ items: todoistState.closed.filter(x => x.project_id === pid), next_cursor: null });
      }
      if (apiPath === 'tasks' && method === 'POST') {
        todoistState.posts++;
        const body = req.postDataJSON();
        const task = {
          id: 'tk' + todoistState.posts,
          project_id: body.project_id,
          content: body.content,
          description: body.description ?? '',
          priority: body.priority ?? 1,
          due: body.due_datetime ? { datetime: body.due_datetime } : (body.due_date ? { date: body.due_date } : null)
        };
        todoistState.open.push(task);
        return json(task);
      }
      if (apiPath.startsWith('tasks/')) {
        const tid = apiPath.slice('tasks/'.length);
        const idx = todoistState.open.findIndex(x => x.id === tid);
        if (method === 'GET') return idx >= 0 ? json(todoistState.open[idx]) : json({}, 404);
        if (method === 'DELETE') {
          todoistState.deletes++;
          if (idx < 0) return json({}, 404);
          todoistState.open.splice(idx, 1);
          return route.fulfill({ status: 204, body: '' });
        }
      }
    }

    return route.abort();
  });

  // Track whether native messaging is ever called in direct mode.
  await sw.evaluate(() => {
    globalThis.nativeCalls = [];
    chrome.runtime.sendNativeMessage = async (_host, req) => {
      globalThis.nativeCalls.push(req);
      return { mode: req.mode, create: 0, update: 0, verified: 0, completed: 0, same: 0, review: 0, skipped: [], rows: [] };
    };
  });

  const ui = await ctx.newPage();
  await ui.goto(root + 'index.html');
  await sw.evaluate(() => { globalThis.fixturesReady = true; });
  await ui.waitForFunction(() => document.querySelectorAll('#items article').length === 2, null, { timeout: 10000 });

  // 默认仍为本机程序模式
  assert.equal(await ui.locator('#todoist-mode-badge').textContent(), '本机程序 / TodoFly');

  // 1. 打开连接方式弹窗，切换到直连模式，先测无效 Token 报错且不泄露明文
  await ui.locator('#todoist-connect').click();
  await ui.waitForFunction(() => document.querySelector('#todoist-dialog').open);
  await ui.locator('input[name="todoist-transport"][value="direct"]').check();
  await ui.locator('#todoist-token').fill('invalid_secret_token_0000');
  await ui.locator('#todoist-verify').click();
  await ui.waitForFunction(() => document.querySelector('#todoist-dialog-status').textContent.includes('Token 无效'), null, { timeout: 5000 });
  assert.ok(!(await ui.locator('#todoist-dialog-status').textContent()).includes('invalid_secret_token_0000'));

  // 2. 输入有效 Token 验证加载项目（仅列出私人非收件箱项目），并新建私人项目「期末作业清单」
  await ui.locator('#todoist-token').fill(VALID_TOKEN);
  await ui.locator('#todoist-verify').click();
  await ui.waitForFunction(() => document.querySelector('#todoist-project').options.length === 1, null, { timeout: 5000 });
  assert.equal(await ui.locator('#todoist-project option').first().textContent(), '私人备忘');

  await ui.locator('#todoist-new-project').fill('期末作业清单');
  await ui.locator('#todoist-create-project').click();
  await ui.waitForFunction(() => document.querySelector('#todoist-dialog-status').textContent.includes('已新建并选中'), null, { timeout: 5000 });
  await ui.locator('#todoist-save').click();
  await ui.waitForFunction(() => !document.querySelector('#todoist-dialog').open, null, { timeout: 5000 });

  // 3. 确认主界面展示新项目且 DOM 中不泄露明文 Token
  assert.equal(await ui.locator('#todoist-heading').textContent(), 'Todoist · 期末作业清单');
  assert.equal(await ui.locator('#todoist-mode-badge').textContent(), 'API 直连 · 已连接');
  const domText = await ui.evaluate(() => document.documentElement.innerHTML);
  assert.ok(!domText.includes(VALID_TOKEN), 'DOM must not expose raw API token');

  // 4. 预览与确认同步（直连 Todoist API，不触发 native messaging）
  const nativeBefore = await sw.evaluate(() => globalThis.nativeCalls.length);
  await ui.locator('#preview').click();
  await ui.waitForFunction(() => document.querySelector('#outcome').textContent.includes('预览 · 新增 2'), null, { timeout: 5000 });
  await ui.locator('#sync').click();
  await ui.waitForFunction(() => document.querySelector('#outcome').textContent.includes('已核验 2 项写入'), null, { timeout: 5000 });
  assert.equal(todoistState.posts, 2);
  assert.equal(todoistState.open.length, 2);
  assert.equal(await sw.evaluate(() => globalThis.nativeCalls.length), nativeBefore);

  // 5. 开启自动同步并刷新，验证直连自动同步幂等且不触发 native messaging
  await ui.locator('#auto').check();
  await ui.locator('#refresh').click();
  await ui.waitForFunction(async () => {
    const { todo } = await chrome.storage.local.get('todo');
    return todo?.mode === 'auto' && !todo?.busy && todo?.same === 2;
  }, null, { timeout: 10000 });
  assert.equal(todoistState.posts, 2);
  assert.equal(await sw.evaluate(() => globalThis.nativeCalls.length), nativeBefore);

  // 6. 添加排除规则并勾选清理 Todoist 已同步任务 -> 直连 DELETE 回读删除
  await ui.locator('#items article', { hasText: '通知确认' }).locator('button[data-quick="single"]').click();
  await ui.waitForFunction(() => document.querySelector('#rule-dialog').open);
  assert.match(await ui.locator('#rule-cleanup-hint').textContent(), /期末作业清单/);
  await ui.locator('#rule-cleanup').check();
  await ui.locator('#rule-submit').click();
  await ui.waitForFunction(() => !document.querySelector('#rule-dialog').open, null, { timeout: 5000 });
  await ui.waitForFunction(() => document.querySelector('#rules-status').textContent.includes('已清理 1 条未完成任务'), null, { timeout: 5000 });
  assert.equal(todoistState.deletes, 1);
  assert.equal(todoistState.open.length, 1);
  assert.equal(todoistState.open[0].content, '线性代数｜第一次作业');

  // 7. 断开并清除 Token -> 确认 storage 清除、auto 关闭、界面回退未连接；再切回本机程序模式
  await ui.locator('#todoist-connect').click();
  await ui.waitForFunction(() => document.querySelector('#todoist-dialog').open);
  await ui.waitForFunction(() => !document.querySelector('#todoist-saved-box').hidden, null, { timeout: 5000 });
  assert.match(await ui.locator('#todoist-saved-label').textContent(), /••••1234/);
  await ui.locator('#todoist-disconnect').click();
  await ui.waitForFunction(() => document.querySelector('#todoist-saved-box').hidden, null, { timeout: 5000 });
  const afterDisconnect = await ui.evaluate(() => chrome.storage.local.get(['todoistDirectToken', 'dailySync']));
  assert.equal(afterDisconnect.todoistDirectToken, undefined);
  assert.equal(afterDisconnect.dailySync, false);

  await ui.locator('input[name="todoist-transport"][value="native"]').check();
  await ui.locator('#todoist-save').click();
  await ui.waitForFunction(() => !document.querySelector('#todoist-dialog').open, null, { timeout: 5000 });
  assert.equal(await ui.locator('#todoist-mode-badge').textContent(), '本机程序 / TodoFly');
});
