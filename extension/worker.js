'use strict';
if (typeof importScripts === 'function') importScripts('rules.js', 'todoist.js', 'tyche-auth.js');
const sites = {learn:'https://learn.tsinghua.edu.cn/', rain:'https://pro.yuketang.cn/v2/web/index'};
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
const day = ms => new Date(ms+8*3600000).toISOString().slice(0,10);
const morning = ms => Date.parse(day(ms)+'T08:00:00+08:00');
let running, syncing;

function normalizeTodoistConfig(raw) {
  const transport = raw?.transport === 'direct' ? 'direct' : 'native';
  const projectId = typeof raw?.projectId === 'string' ? raw.projectId.trim() : '';
  const projectName = typeof raw?.projectName === 'string' && raw.projectName.trim()
    ? raw.projectName.trim()
    : (transport === 'native' ? '课程作业' : '');
  return { transport, projectId, projectName };
}

async function getTodoistState() {
  const { todoistConfig, todoistDirectToken } = await chrome.storage.local.get(['todoistConfig', 'todoistDirectToken']);
  const config = normalizeTodoistConfig(todoistConfig);
  const token = typeof todoistDirectToken === 'string' ? todoistDirectToken.trim() : '';
  return {
    config,
    token,
    hasToken: !!token,
    tokenHint: token && typeof TodoistDirect !== 'undefined' ? TodoistDirect.maskToken(token) : ''
  };
}

function directErrorText(err, fallback) {
  if (typeof TodoistDirect !== 'undefined' && err instanceof TodoistDirect.SyncError) {
    return err.message;
  }
  return fallback;
}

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
  const { config, token } = await getTodoistState();
  await chrome.storage.local.set({todo:{at,mode,transport:config.transport,busy:Date.now()}});
  let result;
  if (config.transport === 'direct') {
    if (!token || !config.projectId) {
      result = {error:'尚未连接 Todoist，请点击「连接方式」输入个人 API Token 并选择私人项目'};
    } else {
      try {
        result = await TodoistDirect.runSync(token, config.projectId, compact(report), mode, proof);
        if (result?.projectName && result.projectName !== config.projectName) {
          await chrome.storage.local.set({ todoistConfig: { ...config, projectName: result.projectName } });
        }
      } catch (e) {
        result = {error: directErrorText(e, '直连 Todoist 同步失败，请稍后重试')};
      }
    }
  } else {
    try {
      result=await chrome.runtime.sendNativeMessage('cn.thu.homework.todoist',{mode,report:compact(report),proof});
      if(!result?.error && result?.mode!==mode) throw Error();
    } catch {
      result={error:'未能连接本机同步程序，请检查安装和扩展权限，或改用「直连 Todoist API」'};
    }
  }
  await chrome.storage.local.set({todo:{...result,mode,at,transport:config.transport}});
  await updateBadge(report,result);
}

async function cleanupTodoist(at, matched) {
  const runCleanup = async () => {
    const { config, token } = await getTodoistState();
    const results = {};
    for (const site of ['learn', 'rain']) {
      results[site] = {status: 'ok', items: packItems(matched[site] ?? [])};
    }
    if (config.transport === 'direct') {
      if (!token || !config.projectId) {
        return {error: '尚未连接 Todoist，请在「连接方式」中完成配置'};
      }
      try {
        const result = await TodoistDirect.runCleanup(token, config.projectId, {at, results});
        if (result?.projectName && result.projectName !== config.projectName) {
          await chrome.storage.local.set({ todoistConfig: { ...config, projectName: result.projectName } });
        }
        return result;
      } catch (e) {
        return {error: directErrorText(e, '直连 Todoist 清理任务失败，请稍后重试')};
      }
    }
    try {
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

async function handleTodoistGetStatus() {
  const { config, hasToken, tokenHint } = await getTodoistState();
  return { ok: true, config, hasToken, tokenHint };
}

async function handleTodoistFetchProjects(rawToken) {
  const state = await getTodoistState();
  const token = typeof rawToken === 'string' && rawToken.trim() ? rawToken.trim() : state.token;
  if (!token) return { ok: false, error: '请先输入 Todoist 个人 API Token' };
  try {
    const res = await TodoistDirect.listPrivateProjects(token);
    return { ok: true, ...res };
  } catch (e) {
    return { ok: false, error: directErrorText(e, '无法读取 Todoist 项目列表，请检查网络或 Token') };
  }
}

async function handleTodoistCreateProject(rawToken, name) {
  const state = await getTodoistState();
  const token = typeof rawToken === 'string' && rawToken.trim() ? rawToken.trim() : state.token;
  if (!token) return { ok: false, error: '请先输入 Todoist 个人 API Token' };
  try {
    const project = await TodoistDirect.createPrivateProject(token, name);
    const listed = await TodoistDirect.listPrivateProjects(token);
    const projects = listed.projects.some(p => p.id === project.id)
      ? listed.projects
      : [project, ...listed.projects];
    return { ok: true, project, projects, tokenHint: listed.tokenHint };
  } catch (e) {
    return { ok: false, error: directErrorText(e, '新建 Todoist 私人项目失败，请稍后重试') };
  }
}

async function handleTodoistSaveConfig(msg) {
  const transport = msg?.transport === 'direct' ? 'direct' : 'native';
  const prev = await getTodoistState();
  const { report, dailySync } = await chrome.storage.local.get(['report', 'dailySync']);

  if (transport === 'native') {
    const nextConfig = {
      transport: 'native',
      projectId: prev.config.projectId,
      projectName: prev.config.projectName
    };
    const patch = { todoistConfig: nextConfig, todo: null };
    if (prev.config.transport !== 'native' && dailySync) patch.dailySync = false;
    await chrome.storage.local.set(patch);
    if (report) await updateBadge(report, null);
    return { ok: true, config: normalizeTodoistConfig(nextConfig), hasToken: prev.hasToken, tokenHint: prev.tokenHint };
  }

  const candidateToken = typeof msg?.token === 'string' && msg.token.trim() ? msg.token.trim() : prev.token;
  if (!candidateToken) return { ok: false, error: '请先输入并验证 Todoist 个人 API Token' };
  const projectId = typeof msg?.projectId === 'string' ? msg.projectId.trim() : '';
  if (!projectId) return { ok: false, error: '请选择或新建一个私人 Todoist 项目' };

  try {
    const safeToken = TodoistDirect.validateToken(candidateToken);
    const verified = await TodoistDirect.checkProject(safeToken, projectId);
    const nextConfig = {
      transport: 'direct',
      projectId: verified.id,
      projectName: verified.name
    };
    const targetChanged = prev.config.transport !== 'direct' || prev.config.projectId !== verified.id;
    const patch = {
      todoistConfig: nextConfig,
      todoistDirectToken: safeToken,
      todo: null
    };
    if (targetChanged && dailySync) patch.dailySync = false;
    await chrome.storage.local.set(patch);
    if (report) await updateBadge(report, null);
    return {
      ok: true,
      config: nextConfig,
      hasToken: true,
      tokenHint: TodoistDirect.maskToken(safeToken)
    };
  } catch (e) {
    return { ok: false, error: directErrorText(e, '保存 Todoist 连接失败，请检查 Token 与所选项目') };
  }
}

async function handleTodoistDisconnect() {
  const prev = await getTodoistState();
  const { report } = await chrome.storage.local.get('report');
  const nextConfig = {
    transport: prev.config.transport,
    projectId: '',
    projectName: prev.config.transport === 'native' ? '课程作业' : ''
  };
  if (typeof chrome.storage.local.remove === 'function') {
    await chrome.storage.local.remove('todoistDirectToken');
  } else {
    await chrome.storage.local.set({ todoistDirectToken: '' });
  }
  const patch = { todoistConfig: nextConfig, todo: null };
  if (prev.config.transport === 'direct') patch.dailySync = false;
  await chrome.storage.local.set(patch);
  if (report) await updateBadge(report, null);
  return { ok: true, config: nextConfig, hasToken: false, tokenHint: '' };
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
    const hasItems = Object.values(report.results).some(x=>x.status==='ok' && x.items?.length);
    const { config } = await getTodoistState();
    if((await chrome.storage.local.get('dailySync')).dailySync) {
      await todoist('auto',report);
      if(config.transport === 'direct' && bridgePort && hasItems) {
        await chrome.runtime.sendNativeMessage('cn.thu.homework.todoist',{mode:'index',report:compact(report)}).catch(()=>{});
      }
    } else if((config.transport === 'native' || bridgePort) && hasItems) {
      await chrome.runtime.sendNativeMessage('cn.thu.homework.todoist',{mode:'index',report:compact(report)}).catch(()=>{});
    }
  } finally { clearInterval(pulse); }
}
let bridgePort = null;
let bridgeRetryTimer = null;
let bridgeFailures = 0;

function connectBridge(reset = false) {
  if (reset) bridgeFailures = 0;
  if (bridgePort || typeof chrome?.runtime?.connectNative !== 'function') return;
  let port;
  try {
    port = chrome.runtime.connectNative('cn.thu.homework.todoist');
  } catch {
    return;
  }
  if (!port) return;
  bridgePort = port;
  const connectedAt = Date.now();
  let ready = false;

  port.onMessage.addListener(msg => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ready') {
      ready = true;
      bridgeFailures = 0;
      return;
    }
    if (msg.type === 'busy') {
      bridgeFailures = 99;
      return;
    }
    if (msg.type === 'refresh' && typeof msg.id === 'string') {
      handleBridgeRefresh(port, msg.id);
    }
  });

  port.onDisconnect.addListener(() => {
    const err = chrome.runtime?.lastError?.message || '';
    if (bridgePort === port) bridgePort = null;
    if (/not found|forbidden|prohibited|specified native messaging host/i.test(err)) {
      return;
    }
    if (!ready && Date.now() - connectedAt < 1000) bridgeFailures++;
    else bridgeFailures = 0;
    if (bridgeFailures >= 4) return;
    const delay = ready ? 3000 : Math.min(60000, 3000 * (1 << bridgeFailures));
    if (typeof setTimeout === 'function') {
      if (bridgeRetryTimer && typeof clearTimeout === 'function') clearTimeout(bridgeRetryTimer);
      bridgeRetryTimer = setTimeout(() => { bridgeRetryTimer = null; connectBridge(); }, delay);
    }
  });

  try {
    port.postMessage({ mode: 'bridge' });
  } catch {
    if (bridgePort === port) bridgePort = null;
  }
}

async function handleBridgeRefresh(port, id) {
  try {
    await run();
    const { report, todo, dailySync } = await chrome.storage.local.get(['report', 'todo', 'dailySync']);
    const results = report?.results || {};
    const learnOk = results.learn?.status === 'ok';
    const rainOk = results.rain?.status === 'ok';
    const ok = learnOk && rainOk && !todo?.error;
    let error = null;
    if (todo?.error) error = todo.error;
    else if (!learnOk && !rainOk) error = '双平台均未能读取，请在 Edge 检查登录';
    else if (!learnOk) error = '网络学堂读取未完整，请在 Edge 查看';
    else if (!rainOk) error = '雨课堂读取未完整，请在 Edge 查看';
    const items = Object.values(results).reduce((n, x) => n + (x?.items?.length || 0), 0);
    try {
      port.postMessage({ mode: 'bridge_done', id, ok, synced: !!dailySync, items, error });
    } catch {}
  } catch {
    try {
      port.postMessage({ mode: 'bridge_done', id, ok: false, synced: false, items: 0, error: '清华作业刷新异常' });
    } catch {}
  }
}

function run() {
  return running ??= Promise.resolve(syncing).catch(()=>{}).then(execute).finally(()=>{running=null});
}
async function schedule(first=false) {
  await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
  connectBridge();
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
  connectBridge(true);
  if(msg==='refresh') run().then(()=>respond(true),()=>respond(false));
  else if(msg==='preview'||msg==='sync') {
    if(running || syncing) {respond(false);return;}
    syncing=manual(msg).finally(()=>{syncing=null});
    syncing.then(respond,()=>respond(false));
  } else if (msg && typeof msg === 'object' && msg.type === 'saveRules') {
    saveRules(msg.rules, msg.cleanupRule).then(respond, e=>respond({ok:false, error:e?.message || '保存规则失败'}));
  } else if (msg && typeof msg === 'object' && msg.type === 'ensureRules') {
    loadRules().then(rules=>respond({ok:true, rules}), e=>respond({ok:false, error:e?.message || '读取规则失败'}));
  } else if (msg && typeof msg === 'object' && msg.type === 'todoistGetStatus') {
    handleTodoistGetStatus().then(respond, e=>respond({ok:false, error:e?.message || '读取 Todoist 配置失败'}));
  } else if (msg && typeof msg === 'object' && msg.type === 'todoistFetchProjects') {
    handleTodoistFetchProjects(msg.token).then(respond, e=>respond({ok:false, error:e?.message || '读取项目列表失败'}));
  } else if (msg && typeof msg === 'object' && msg.type === 'todoistCreateProject') {
    handleTodoistCreateProject(msg.token, msg.name).then(respond, e=>respond({ok:false, error:e?.message || '新建项目失败'}));
  } else if (msg && typeof msg === 'object' && msg.type === 'todoistSaveConfig') {
    handleTodoistSaveConfig(msg).then(respond, e=>respond({ok:false, error:e?.message || '保存连接配置失败'}));
  } else if (msg && typeof msg === 'object' && msg.type === 'todoistDisconnect') {
    handleTodoistDisconnect().then(respond, e=>respond({ok:false, error:e?.message || '断开连接失败'}));
  } else return;
  return true;
});
connectBridge();
