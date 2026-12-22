'use strict';
if (typeof importScripts === 'function') importScripts('rules.js');
const sites = {learn:'https://learn.tsinghua.edu.cn/', rain:'https://pro.yuketang.cn/v2/web/index'};
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
const day = ms => new Date(ms+8*3600000).toISOString().slice(0,10);
const morning = ms => Date.parse(day(ms)+'T08:00:00+08:00');
let running, syncing;
async function loadRules() {
  const {exclusionRules} = await chrome.storage.local.get('exclusionRules');
  if (exclusionRules === undefined) {
    const initial = ExclusionRules.defaultRules();
    await chrome.storage.local.set({exclusionRules: initial});
    return initial;
  }
  return ExclusionRules.normalizeStoredRules(exclusionRules);
}

async function updateBadge(report, todo) {
  if (!report?.results) {
    await chrome.action.setBadgeText({text:''});
    return;
  }
  const ok = Object.values(report.results).every(x=>x.status==='ok');
  const warn = !ok || !!(todo && (todo.error || todo.review));
  const count = Object.values(report.results).reduce((n,x)=>n+(x.items?.length||0),0);
  await chrome.action.setBadgeText({text:warn?'!':String(count)});
  await chrome.action.setBadgeBackgroundColor({color:warn?'#aa461f':'#126453'});
}

function packItems(items) {
  return items?.map(({course,title,courseId,sourceId,submitId,key,due})=>
    submitId ? {course,title,courseId,sourceId,submitId,key,due}
             : {course,title,courseId,sourceId,key,due});
}

function compact(report) {
  const results={};
  for(const [site,{status,items}] of Object.entries(report.results)) {
    results[site]={status,items:packItems(items)};
  }
  return {at:report.at,results};
}
async function todoist(mode,report,proof) {
  const at=report.at;
  await chrome.storage.local.set({todo:{at,mode,busy:Date.now()}});
  let result;
  try {
    result=await chrome.runtime.sendNativeMessage('cn.thu.homework.todoist',{mode,report:compact(report),proof});
    if(!result?.error && result?.mode!==mode) throw Error();
  } catch {
    result={error:'未能连接本机同步程序，请检查安装和扩展权限，再重新预览'};
  }
  await chrome.storage.local.set({todo:{...result,mode,at}});
  await updateBadge(report,result);
}

async function cleanupTodoist(at, matched) {
  const runCleanup = async () => {
    try {
      const results = {};
      for (const site of ['learn', 'rain']) {
        results[site] = {status: 'ok', items: packItems(matched[site] ?? [])};
      }
      const result = await chrome.runtime.sendNativeMessage('cn.thu.homework.todoist', {
        mode: 'cleanup',
        report: {at, results}
      });
      if (result?.error === '未知操作') {
        return {error: '本机同步程序版本较旧，不支持清理任务，请重新运行 install.ps1 更新'};
      }
      if (!result?.error && result?.mode !== 'cleanup') throw Error();
      return result;
    } catch {
      return {error: '未能连接本机同步程序，请检查安装和扩展权限'};
    }
  };
  const p = Promise.resolve(syncing).catch(()=>{}).then(runCleanup);
  const tracked = p.finally(()=>{if(syncing===tracked) syncing=null;});
  syncing = tracked;
  return await tracked;
}

async function manual(mode) {
  const {report,todo}=await chrome.storage.local.get(['report','todo']);
  if(!report) return false;
  if(mode==='sync' && (todo?.mode!=='preview'||todo.at!==report.at||!todo.fingerprint)) return false;
  await todoist(mode,report,todo?.fingerprint);
  return true;
}

async function saveRules(nextRules, cleanupRule) {
  if (!Array.isArray(nextRules)) return {ok:false, error:'规则列表格式异常'};
  const validated = [];
  const seen = new Set();
  for (const raw of nextRules) {
    const res = ExclusionRules.validateRule(raw);
    if (!res.ok) return {ok:false, error:res.error};
    if (seen.has(res.rule.id)) res.rule.id = ExclusionRules.generateId();
    seen.add(res.rule.id);
    validated.push(res.rule);
  }
  const stored = await chrome.storage.local.get(['rawReport','report','goodRaw','good']);
  const rawReport = stored.rawReport ?? (stored.report ? ExclusionRules.extractRawReport(stored.report) : null);
  const goodRaw = stored.goodRaw ?? (stored.good ? {...stored.good} : {});
  const report = rawReport ? ExclusionRules.applyRulesToReport(rawReport, validated) : (stored.report ?? null);
  const good = ExclusionRules.applyRulesToGood(goodRaw, validated);
  const patch = {exclusionRules: validated, goodRaw, good};
  if (rawReport) patch.rawReport = rawReport;
  if (report) {
    patch.report = report;
    patch.todo = null;
  }
  await chrome.storage.local.set(patch);
  if (report) await updateBadge(report, null);

  let cleanup = null;
  if (cleanupRule) {
    const validCleanup = ExclusionRules.validateRule(cleanupRule);
    if (validCleanup.ok && validCleanup.rule.enabled) {
      if (!rawReport) {
        cleanup = {mode:'cleanup', deleted:0, notFound:0, review:0, verified:0, rows:[]};
      } else {
        const matched = ExclusionRules.collectMatchedItems(rawReport, validCleanup.rule);
        const total = matched.learn.length + matched.rain.length;
        if (total === 0) {
          cleanup = {mode:'cleanup', deleted:0, notFound:0, review:0, verified:0, rows:[]};
        } else {
          cleanup = await cleanupTodoist(rawReport.at, matched);
        }
      }
    }
  }
  return {ok:true, rules:validated, cleanup};
}

async function visit(site) {
  const started = Date.now();
  let tab;
  try {
    tab = await chrome.tabs.create({active:false, url:sites[site]});
    // Only the student home or course index has a receiver. SSO runs in its
    // own extension. No message or script ever targets the identity provider.
    while(Date.now()-started < 65000) {
      await sleep(1000);
      const state = await chrome.tabs.get(tab.id);
      if (state.status !== 'complete') continue;
      const ready = await chrome.tabs.sendMessage(tab.id,{ping:site}).catch(()=>false);
      if (!ready) continue;
      const result = await Promise.race([
        chrome.tabs.sendMessage(tab.id,{read:site}),
        sleep(120000).then(()=>{throw Error()})
      ]);
      if (!result?.status) throw Error();
      return {...result, ms:Date.now()-started};
    }
    return failure(site==='learn'?'未进入学生首页，请检查统一登录助手和人工验证':'请在 Edge 登录荷塘雨课堂后重试');
  } catch {
    return failure('后台标签页关闭、加载中断或查询超时');
  } finally {
    if (tab) {
      const current = await chrome.tabs.get(tab.id).catch(()=>null);
      if (current && !current.active) await chrome.tabs.remove(tab.id).catch(()=>{});
    }
  }
}
function failure(error) {
  return {status:'error', issues:[{error}]};
}
async function execute() {
  const start = Date.now();
  const {goodRaw={}, good={}} = await chrome.storage.local.get(['goodRaw','good']);
  await chrome.storage.local.set({started:start});
  // Keep the MV3 worker alive during long multi-course requests.
  const pulse = setInterval(()=>chrome.runtime.getPlatformInfo(),20000);
  try {
    const rawResults = {};
    await Promise.all(Object.keys(sites).map(async site=>{
      const result = await visit(site);
      rawResults[site] = result;
      if(result.status==='ok') goodRaw[site]={at:start,items:result.items};
    }));
    for (const site of Object.keys(sites)) {
      if (!goodRaw[site] && good[site]) goodRaw[site] = good[site];
    }
    const rules = await loadRules();
    const rawReport = {at:start, ms:Date.now()-start, results:rawResults};
    const report = ExclusionRules.applyRulesToReport(rawReport, rules);
    const filteredGood = ExclusionRules.applyRulesToGood(goodRaw, rules);
    await chrome.storage.local.set({rawReport, report, goodRaw, good:filteredGood, started:null, todo:null});
    await updateBadge(report, null);
    if((await chrome.storage.local.get('dailySync')).dailySync) await todoist('auto',report);
    else if(Object.values(report.results).some(x=>x.status==='ok' && x.items?.length)) {
      chrome.runtime.sendNativeMessage('cn.thu.homework.todoist',{mode:'index',report:compact(report)}).catch(()=>{});
    }
  } finally { clearInterval(pulse); }
}
function run() {
  return running ??= Promise.resolve(syncing).catch(()=>{}).then(execute).finally(()=>{running=null});
}
async function schedule(first=false) {
  await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
  const now = Date.now();
  const today = morning(now);
  await chrome.alarms.create('daily',{when:today>now?today:today+86400000});
  const {report} = await chrome.storage.local.get('report');
  if (first || (today<=now && !(report?.at>=today))) await run();
}
chrome.runtime.onInstalled.addListener(()=>schedule(true));
chrome.runtime.onStartup.addListener(()=>schedule());
chrome.alarms.onAlarm.addListener(a=>{if(a.name==='daily') return schedule()});
chrome.action.onClicked.addListener(()=>chrome.runtime.openOptionsPage());
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
  if (sender.url!==chrome.runtime.getURL('index.html')) return;
  if(msg==='refresh') run().then(()=>respond(true),()=>respond(false));
  else if(msg==='preview'||msg==='sync') {
    if(running || syncing) {respond(false);return;}
    syncing=manual(msg).finally(()=>{syncing=null});
    syncing.then(respond,()=>respond(false));
  } else if (msg && typeof msg === 'object' && msg.type === 'saveRules') {
    saveRules(msg.rules, msg.cleanupRule).then(respond, e=>respond({ok:false, error:e?.message || '保存规则失败'}));
  } else if (msg && typeof msg === 'object' && msg.type === 'ensureRules') {
    loadRules().then(rules=>respond({ok:true, rules}), e=>respond({ok:false, error:e?.message || '读取规则失败'}));
  } else return;
  return true;
});
