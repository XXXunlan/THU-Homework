'use strict';
const $ = id => document.getElementById(id);
const fmt = ms => new Date(ms).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
const SITE_NAMES = { learn: '网络学堂', rain: '荷塘雨课堂', oj:'Tyche OJ' };

function add(parent, tag, text, cls = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  if (cls) el.className = cls;
  parent.append(el);
  return el;
}

let latest = null;
let latestRaw = null;
let currentRules = [];
let renderSeq = 0;
let dialogState = { mode: 'add', editId: null, candidates: [], activeCandidate: 0 };
let pendingImport = null;
let todoistStatus = {
  config: { transport: 'native', projectId: '', projectName: '课程作业' },
  hasToken: false,
  tokenHint: ''
};
let todoistDialogState = {
  transport: 'native',
  hasSavedToken: false,
  tokenHint: '',
  replacingToken: false,
  verifiedToken: '',
  projects: [],
  selectedProjectId: '',
  busy: false
};

function targetProjectName() {
  if (todoistStatus.config.transport === 'direct') {
    return todoistStatus.config.projectName || '目标项目';
  }
  return '课程作业';
}

function isTodoistDirectReady() {
  return todoistStatus.config.transport !== 'direct' ||
    (todoistStatus.hasToken && !!todoistStatus.config.projectId);
}

function allRawEntries() {
  const entries = [];
  const src = latest?.results?.oj ? ExclusionRules.extractRawReport(latest) :
    latestRaw ?? (latest ? ExclusionRules.extractRawReport(latest) : null);
  if (!src?.results) return entries;
  for (const site of ['learn', 'rain','oj']) {
    const r = src.results[site];
    for (const item of r?.items ?? []) {
      entries.push({ site, siteName: SITE_NAMES[site], item });
    }
  }
  entries.sort((a, b) => (a.item.due ?? 'Z').localeCompare(b.item.due ?? 'Z'));
  return entries;
}

function setRulesStatus(text, warn = false) {
  const el = $('rules-status');
  el.textContent = text || '';
  el.className = warn ? 'warn' : 'muted';
  el.hidden = !text;
}

function formatCleanupOutcome(cleanup) {
  if (!cleanup) return { text: '', warn: false };
  if (cleanup.error) return { text: '规则已保存，但清理 Todoist 任务失败：' + cleanup.error, warn: true };
  const parts = [];
  if (cleanup.deleted) parts.push('已清理 ' + cleanup.deleted + ' 条未完成任务');
  else parts.push('Todoist 中无对应的未完成任务');
  if (cleanup.review) parts.push(cleanup.review + ' 条需人工核对（含 OJ 标识、重复或周期任务，已跳过）');
  return { text: '规则已保存 · ' + parts.join(' · '), warn: !!cleanup.review };
}

async function persistRules(nextRules, cleanupRule = null) {
  const res = await chrome.runtime.sendMessage({ type: 'saveRules', rules: nextRules, cleanupRule });
  if (!res?.ok) throw new Error(res?.error || '保存规则失败');
  currentRules = res.rules;
  await render();
  return res;
}

function renderTodoistHeader() {
  const cfg = todoistStatus.config;
  const badge = $('todoist-mode-badge');
  if (cfg.transport === 'direct') {
    if (todoistStatus.hasToken && cfg.projectId) {
      $('todoist-heading').textContent = 'Todoist · ' + (cfg.projectName || '已选项目');
      badge.textContent = 'API 直连 · 已连接';
      badge.className = 'tag';
    } else {
      $('todoist-heading').textContent = 'Todoist';
      badge.textContent = 'API 直连 · 未连接';
      badge.className = 'tag tag-warn';
    }
  } else {
    $('todoist-heading').textContent = 'Todoist · 课程作业';
    badge.textContent = '本机程序 / TodoFly';
    badge.className = 'tag';
  }
  renderBridgeBadge();
}

function showPlan(todo, auto, running) {
  renderTodoistHeader();
  const busy = todo?.busy && Date.now() - todo.busy < 180000;
  const pending = !!(running || busy);
  const directReady = isTodoistDirectReady();
  const preview = directReady && todo?.mode === 'preview' && !!todo?.fingerprint;
  $('refresh').disabled = pending;
  $('preview').disabled = pending || !latest || !directReady;
  $('sync').disabled = pending || !preview || !(todo.create + todo.update + (todo.close||0));
  $('auto').checked = !!auto;
  $('auto').disabled = !auto && (pending || !directReady || !todo?.fingerprint);
  $('plan').hidden = !todo?.rows?.length;
  $('rows').replaceChildren();
  const status = $('outcome');
  status.className = todo?.error || todo?.review ? 'warn' : '';
  if (!todo) {
    if (!directReady) {
      status.textContent = '尚未连接 Todoist，请点击右上角「连接方式」输入个人 API Token 并选择私人项目。';
      return;
    }
    status.textContent = auto ? '已开启自动同步' : '先预览本轮清单，可在预览后开启自动同步。';
    return;
  }
  if (todo.busy || todo.error) {
    status.textContent = todo.error || (busy ? '正在连接 Todoist…' : '上次操作中断，请重新预览');
    return;
  }
  status.textContent = (preview ? '预览' : '已核验 ' + todo.verified + ' 项写入') +
    ' · 新增 ' + todo.create + ' · 更新 ' + todo.update + ' · 一致 ' + todo.same +
    ' · 全 AC 标记完成 ' + (todo.close||0) + ' · 已完成 ' + todo.completed + ' · 待核对 ' + todo.review +
    (todo.skipped.length ? ' · 跳过 ' + todo.skipped.join('、') : '');
  const actions = { create: '新增', update: '更新', close: '全 AC，标记完成', same: '一致', completed: '已完成', review: '有重名或冲突，跳过' };
  for (const row of todo.rows) {
    const fields = Object.keys(row.changes ?? {}).map(k => ({
      priority: 'P3', description: '备注', due_date: '日期', due_datetime: '时间'
    })[k]).filter(Boolean);
    add($('rows'), 'p', actions[row.action] + ' · ' + row.name + ' · ' + row.deadline +
      (row.action === 'update' ? ' · ' + fields.join('、') : ''), row.action === 'review' ? 'warn' : '');
  }
}

function updateCourseDatalist() {
  const names = new Set();
  for (const e of allRawEntries()) names.add(e.item.course);
  const src = latestRaw ?? latest;
  if (src?.results) {
    for (const r of Object.values(src.results)) {
      for (const c of r?.coverage ?? []) {
        if (c.name) names.add(c.name);
      }
    }
  }
  const list = $('course-options');
  list.replaceChildren();
  for (const name of [...names].sort()) {
    const opt = document.createElement('option');
    opt.value = name;
    list.append(opt);
  }
}

function renderRules() {
  const entries = allRawEntries();
  const enabledCount = currentRules.filter(r => r.enabled).length;
  $('rules-count').textContent = '已启用 ' + enabledCount + ' / 共 ' + currentRules.length + ' 条';
  const box = $('rules-list');
  box.replaceChildren();
  if (!currentRules.length) {
    add(box, 'p', '暂无排除规则。可点击「添加规则」，或在下方作业清单使用快捷忽略。', 'empty-note');
    return;
  }
  for (const rule of currentRules) {
    const row = add(box, 'div', '', 'rule-row' + (rule.enabled ? '' : ' disabled'));
    const toggleWrap = add(row, 'div', '', 'rule-toggle-wrap rule-main');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = rule.enabled;
    cb.title = rule.enabled ? '停用此规则' : '启用此规则';
    cb.setAttribute('aria-label', (rule.enabled ? '停用' : '启用') + '规则');
    cb.onchange = async () => {
      cb.disabled = true;
      try {
        const next = currentRules.map(r => r.id === rule.id ? { ...r, enabled: cb.checked } : r);
        await persistRules(next);
        setRulesStatus(cb.checked ? '已启用规则' : '已停用规则');
      } catch (e) {
        setRulesStatus(e.message, true);
        await render();
      }
    };
    toggleWrap.append(cb);

    const body = add(toggleWrap, 'div', '', 'rule-main');
    const meta = add(body, 'div', '', 'rule-meta');
    add(meta, 'span', ExclusionRules.PLATFORM_LABELS[rule.platform] || rule.platform, 'tag');
    if (rule.course) {
      const cm = rule.courseMatch && rule.courseMatch !== 'exact'
        ? '（' + ExclusionRules.COURSE_MATCH_LABELS[rule.courseMatch] + '）'
        : '';
      add(meta, 'span', '课程：' + rule.course + cm, 'tag');
    } else {
      add(meta, 'span', '全部课程', 'tag tag-muted');
    }
    if (rule.pattern) {
      add(meta, 'span', ExclusionRules.MATCH_LABELS[rule.matchType] || rule.matchType, 'tag tag-muted');
    } else {
      add(meta, 'span', '整门课程', 'tag tag-muted');
    }
    const hits = entries.filter(e => ExclusionRules.matchesRule(e.item, e.site, rule, { ignoreEnabled: true })).length;
    add(meta, 'small', rule.enabled ? '当前命中 ' + hits + ' 项' : '已停用（潜在命中 ' + hits + ' 项）');

    if (rule.pattern) {
      add(body, 'p', rule.pattern, 'rule-pattern');
    }

    const actions = add(row, 'div', '', 'rule-actions');
    const editBtn = add(actions, 'button', '编辑', 'btn-xs');
    editBtn.type = 'button';
    editBtn.onclick = () => openRuleDialog({ mode: 'edit', rule });
    const delBtn = add(actions, 'button', '删除', 'btn-xs danger');
    delBtn.type = 'button';
    delBtn.onclick = async () => {
      delBtn.disabled = true;
      try {
        await persistRules(currentRules.filter(r => r.id !== rule.id));
        setRulesStatus('已删除规则');
      } catch (e) {
        setRulesStatus(e.message, true);
        await render();
      }
    };
  }
}

function readDialogRule() {
  return {
    id: dialogState.mode === 'edit' && dialogState.editId ? dialogState.editId : ExclusionRules.generateId(),
    enabled: $('rule-enabled').checked,
    platform: $('rule-platform').value,
    course: $('rule-course').value.trim(),
    courseMatch: $('rule-course-match').value,
    matchType: $('rule-match-type').value,
    pattern: $('rule-pattern').value
  };
}

function updateDialogPreview() {
  const draft = readDialogRule();
  const valid = ExclusionRules.validateRule(draft);
  const errEl = $('rule-error');
  const submitBtn = $('rule-submit');
  const list = $('rule-preview-list');
  const titleEl = $('rule-preview-title');
  list.replaceChildren();

  if (dialogState.mode !== 'edit') {
    $('rule-cleanup').disabled = !draft.enabled || draft.platform==='oj';
    if ($('rule-cleanup').disabled) $('rule-cleanup').checked = false;
  }

  if (!valid.ok) {
    errEl.textContent = valid.error;
    errEl.hidden = false;
    submitBtn.disabled = true;
    titleEl.textContent = '当前清单匹配预览';
    add(list, 'small', '请先修正上方规则条件。');
    return;
  }
  errEl.hidden = true;
  submitBtn.disabled = false;

  const entries = allRawEntries();
  const alreadyExcluded = new Set();
  if (latest?.results) {
    for (const [site, r] of Object.entries(latest.results)) {
      for (const item of r?.excluded ?? []) {
        alreadyExcluded.add(site + '\0' + item.key + '\0' + item.sourceId);
      }
    }
  }
  const matched = entries.filter(e => ExclusionRules.matchesRule(e.item, e.site, valid.rule, { ignoreEnabled: true }));
  const newly = matched.filter(e => !alreadyExcluded.has(e.site + '\0' + e.item.key + '\0' + e.item.sourceId));

  titleEl.textContent = matched.length
    ? '当前清单命中 ' + matched.length + ' 项作业' + (newly.length < matched.length ? '（新排除 ' + newly.length + ' 项）' : '')
    : '当前清单暂无命中作业（保存后将对后续抓取生效）';

  if (dialogState.mode !== 'edit') {
    const projectLabel = targetProjectName();
    const eligible=matched.filter(x=>x.site!=='oj').length;
    $('rule-cleanup-hint').textContent = draft.platform==='oj' ? '排除后停止同步，保留 Todoist 中已有的 OJ 任务。' : eligible
      ? '勾选后将检查这 ' + eligible + ' 项作业在 Todoist「' + projectLabel + '」中的未完成任务并删除，保留已完成任务与含 OJ 标识的任务。'
      : '当前清单无命中项；勾选后不会删除任何 Todoist 任务。';
  }

  for (const e of matched) {
    const row = add(list, 'div', '', 'preview-item');
    const isOld = alreadyExcluded.has(e.site + '\0' + e.item.key + '\0' + e.item.sourceId);
    add(row, 'span', e.siteName + ' / ' + e.item.course + '｜' + e.item.title + (isOld ? '（已排除）' : ''));
    add(row, 'time', e.item.due?.slice(0, 16).replace('T', ' ') || '未注明截止');
  }
}

function renderCandidateChips() {
  const wrap = $('rule-candidates');
  const chips = $('rule-candidate-chips');
  chips.replaceChildren();
  if (!dialogState.candidates.length) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  dialogState.candidates.forEach((cand, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip' + (idx === dialogState.activeCandidate ? ' active' : '');
    btn.textContent = cand.label + '（' + cand.matchCount + ' 项）：' + cand.pattern;
    btn.onclick = () => {
      dialogState.activeCandidate = idx;
      $('rule-match-type').value = cand.matchType;
      $('rule-pattern').value = cand.pattern;
      renderCandidateChips();
      updateDialogPreview();
    };
    chips.append(btn);
  });
}

function openRuleDialog(opts = {}) {
  const mode = opts.mode || 'add';
  const rule = opts.rule || {
    platform: 'all', course: '', courseMatch: 'exact', matchType: 'contains', pattern: '', enabled: true
  };
  dialogState = {
    mode,
    editId: mode === 'edit' ? rule.id : null,
    candidates: opts.candidates || [],
    activeCandidate: opts.activeCandidate ?? 0
  };
  $('rule-dialog-title').textContent = opts.title || (mode === 'edit' ? '编辑排除规则' : '添加排除规则');
  $('rule-submit').textContent = mode === 'edit' ? '保存修改' : '确认添加';
  $('rule-platform').value = rule.platform || 'all';
  $('rule-course').value = rule.course || '';
  $('rule-course-match').value = rule.courseMatch || 'exact';
  $('rule-match-type').value = rule.matchType || 'contains';
  $('rule-pattern').value = rule.pattern || '';
  $('rule-enabled').checked = rule.enabled !== false;
  $('rule-hint').textContent = opts.hint || '';
  $('rule-cleanup-wrap').hidden = mode === 'edit';
  $('rule-cleanup').checked = false;
  $('rule-cleanup').disabled = !($('rule-enabled').checked);

  updateCourseDatalist();
  renderCandidateChips();
  updateDialogPreview();
  if (!$('rule-dialog').open) $('rule-dialog').showModal();
}

function openQuickIgnore(kind, item, site) {
  if (kind === 'single') {
    openRuleDialog({
      mode: 'add',
      title: '忽略单项作业',
      rule: { platform: site, course: item.course, courseMatch: 'exact', matchType: 'exact', pattern: item.title, enabled: true }
    });
    return;
  }
  if (kind === 'course') {
    openRuleDialog({
      mode: 'add',
      title: '忽略整门课程',
      rule: { platform: site, course: item.course, courseMatch: 'exact', matchType: 'exact', pattern: '', enabled: true }
    });
    return;
  }
  const entries = allRawEntries();
  const suggestion = ExclusionRules.suggestSeriesCandidates(item, site, entries);
  const chosen = suggestion.candidates[suggestion.defaultIndex] || { matchType: 'contains', pattern: item.title };
  const tokenText = suggestion.tokens.map(t => '「' + t.text + '」').join('、');
  const hint = suggestion.detected
    ? '已识别标题中的日期/序号 ' + tokenText + '，请核对候选规则与下方匹配结果：'
    : '未在标题中识别到明显日期或序号，已生成候选规则，可手动调整后确认：';
  openRuleDialog({
    mode: 'add',
    title: '忽略同系列作业',
    hint,
    candidates: suggestion.candidates,
    activeCandidate: suggestion.defaultIndex,
    rule: {
      platform: site,
      course: item.course,
      courseMatch: 'exact',
      matchType: chosen.matchType,
      pattern: chosen.pattern,
      enabled: true
    }
  });
}

let ojBusy=false;
function renderOJ(raw,projected) {
  const root=$('oj-results');
  root.replaceChildren();
  $('oj-state').textContent=raw ? (raw.cached?'上次核对 ':'核对于 ')+fmt(raw.at) : '尚未检查';
  if(ojBusy) return;
  const excluded=new Set(projected?.excluded?.map(item=>item.key));
  const merged=latest?.results.learn?.items?.filter(i=>i.ojKey).length||0;
  $('oj-message').textContent=raw?.courseName ?
    raw.courseName+' · 待办 '+((projected?.items?.length||0)+merged)+' · 全 AC '+raw.completed.length+
    ' · 规则排除 '+excluded.size+' · 与学堂合并 '+merged+
    (projected?.verified?.length?' · 已覆盖学堂未交 '+projected.verified.length:'') : '可在 OJ 设置中配置外层密码和学生登录。';
  for(const i of raw?.issues??[]) add(root,'p',[i.course,i.error].filter(Boolean).join(' · '),'warn');
  if(!raw?.courseName) return;
  const details=add(root,'details','');
  add(details,'summary','全部核对结果（含已完成和排除项）');
  for(const x of [...raw.items,...raw.completed,...raw.practice]) {
    const row=add(details,'p','');
    const link=add(row,'a',x.title,'inline-link');
    link.href=x.url;link.target='_blank';link.rel='noreferrer';
    row.append(' · '+x.passed+'/'+x.problems.length+' AC'+(x.practice?' · 不计分练习':excluded.has(x.key)?' · 已排除':'')+
      (x.complete?'':' · 未通过 '+x.problems.filter(p=>!p.ac).map(p=>p.title).join('、')));
  }
  for(const title of raw.skipped) add(details,'p',title+' · 已排除','muted');
  add(root,'p','周六常规刷新和 TodoFly 手动刷新都会检查 OJ。同步时，已核实全 AC 的对应任务会自动完成。','muted');
}
$('oj-open').onclick=async()=>{
  const cfg=await chrome.runtime.sendMessage({type:'ojStatus'});
  if(!cfg || cfg.error) { $('oj-message').textContent='无法读取 OJ 设置，请重新加载扩展';return; }
  $('oj-form').reset();
  $('oj-outer').placeholder=cfg.hasOuter?'外层密码已保存，留空保持不变':'输入课程共用密码';
  $('oj-saved').textContent=cfg.hasStudent?'已保存学生登录凭据，两个输入框留空即可沿用。':
    '优先使用 Edge 会话。填写后可在登录过期时自动登录一次。';
  $('oj-clear-outer-wrap').hidden=!cfg.hasOuter;
  $('oj-clear-student-wrap').hidden=!cfg.hasStudent;
  $('oj-group').value=cfg.gid||'';
  $('oj-weekly').checked=!!cfg.weekly;
  $('oj-error').textContent='';
  $('oj-dialog').showModal();
};
$('oj-cancel').onclick=()=>$('oj-dialog').close();
$('oj-dialog').onclose=()=>$('oj-form').reset();
$('oj-form').onsubmit=async e=>{
  e.preventDefault();
  $('oj-save').disabled=true;
  try {
    const result=await chrome.runtime.sendMessage({type:'ojSave',outer:$('oj-outer').value,
      username:$('oj-user').value,password:$('oj-password').value,gid:$('oj-group').value,
      clearOuter:$('oj-clear-outer').checked,clearStudent:$('oj-clear-student').checked,
      weekly:$('oj-weekly').checked&&!$('oj-clear-outer').checked});
    if(!result?.ok) { $('oj-error').textContent=result?.error||'保存失败';return; }
    $('oj-dialog').close();
    $('oj-message').textContent='设置已保存，点「单独检查 OJ」即可验证，不会触发 Todoist 同步。';
  } catch { $('oj-error').textContent='扩展连接中断，请重试'; }
  finally { $('oj-save').disabled=false; }
};
$('oj-check').onclick=async()=>{
  ojBusy=$('oj-check').disabled=$('oj-open').disabled=true;
  $('oj-message').textContent='正在核对学生登录和每道题的评测结果…';
  let error;
  try {
    const r=await chrome.runtime.sendMessage({type:'ojCheck'});
    if(!r?.ok) error=r?.error||'OJ 查询失败';
  } catch { error='OJ 查询中断，请重试'; }
  finally {
    ojBusy=$('oj-check').disabled=$('oj-open').disabled=false;
    await render();
    if(error) $('oj-message').textContent=error;
  }
};

async function render() {
  const seq = ++renderSeq;
  const data = await chrome.storage.local.get(['started', 'report', 'rawReport', 'good', 'todo', 'dailySync', 'exclusionRules']);
  if (seq !== renderSeq) return;

  try {
    const st = await chrome.runtime.sendMessage({ type: 'todoistGetStatus' });
    if (st?.ok && st.config) {
      todoistStatus = { config: st.config, hasToken: !!st.hasToken, tokenHint: st.tokenHint || '' };
    }
  } catch { /* Keep previous status on transient error. */ }
  if (seq !== renderSeq) return;

  let rules = data.exclusionRules;
  if (rules === undefined) {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'ensureRules' });
      rules = res?.ok ? res.rules : ExclusionRules.defaultRules();
    } catch {
      rules = ExclusionRules.defaultRules();
    }
    if (seq !== renderSeq) return;
  } else {
    rules = ExclusionRules.normalizeStoredRules(rules);
  }
  currentRules = rules;
  latest = data.report ?? null;
  latestRaw = data.rawReport ?? (latest ? ExclusionRules.extractRawReport(latest) : null);
  renderOJ(latestRaw?.results?.oj,latest?.results?.oj);

  const running = data.started && Date.now() - data.started < 200000;
  showPlan(data.todo?.at === latest?.at ? data.todo : null, data.dailySync, running);
  $('save').disabled = !latest;
  $('time').textContent = running ? '正在查询，登录过期时会等待自动跳转…' :
    data.started ? '上次查询中断，请重新刷新' :
    latest ? '上次检查 ' + fmt(latest.at) + ' · 耗时 ' + (latest.ms / 1000).toFixed(1) + ' 秒 · 北京时间' : '尚未查询';

  $('sources').replaceChildren();
  $('items').replaceChildren();
  $('excluded-items').replaceChildren();

  if (latest) {
    const activeRows = [];
    const excludedRows = [];
    for (const [key, name] of Object.entries(SITE_NAMES)) {
      const r = latest.results[key];
      if(!r) continue;
      if(key==='oj') {
        for(const i of r.items??[]) activeRows.push({...i,site:key,name});
        for(const i of r.excluded??[]) excludedRows.push({...i,site:key,name});
        continue;
      }
      const card = add($('sources'), 'article', '');
      add(card, 'strong', name);
      const ok = r.status === 'ok';
      const count = r.coverage?.length;
      add(card, 'span', ok ? count + ' 个班级 · ' + r.items.length + ' 项' :
        r.status === 'partial' ? '部分班级读取失败' : '未能读取', ok ? '' : 'warn');
      for (const issue of r.issues ?? []) add(card, 'p', [issue.course, issue.error].filter(Boolean).join(' · '), 'warn');
      if (r.excluded?.length) add(card, 'p', '已按规则排除 ' + r.excluded.length + ' 项', 'muted');
      if (!ok && data.good?.[key]) {
        const old = add(card, 'details', '');
        add(old, 'summary', '上次完整结果 · ' + fmt(data.good[key].at));
        for (const i of data.good[key].items) add(old, 'p', i.course + '｜' + i.title);
      }
      for (const i of r.items ?? []) activeRows.push({ ...i, site: key, name });
      for (const i of r.excluded ?? []) excludedRows.push({ ...i, site: key, name });
    }
    activeRows.sort((a, b) => (a.due ?? 'Z').localeCompare(b.due ?? 'Z'));
    excludedRows.sort((a, b) => (a.due ?? 'Z').localeCompare(b.due ?? 'Z'));

    if (!activeRows.length) {
      add($('items'), 'p', excludedRows.length ? '当前无待显示作业（已排除作业已折叠在下方）。' : '当前无未完成作业。', 'empty-note');
    } else {
      for (const i of activeRows) {
        const row = add($('items'), 'article', '');
        const body = add(row, 'div', '', 'item-body');
        add(body, 'small', i.name + ' / ' + i.course);
        const link = add(body, 'a', i.title);
        link.href = i.url;
        link.target = '_blank';
        link.rel = 'noreferrer';
        if(i.problems) {
          const progress=add(body,'details','');
          add(progress,'summary','OJ 已通过 '+i.passed+' / '+i.problems.length+' 题');
          for(const p of i.problems) add(progress,'p',(p.ac?'AC · ':'未通过 · ')+p.title,p.ac?'muted':'warn');
          if(i.ojUrl) {
            const go=add(progress,'a','打开 OJ 作业','inline-link');
            go.href=i.ojUrl;go.target='_blank';go.rel='noreferrer';
          }
        }
        if (i.description) {
          const detail = add(body, 'details', '');
          add(detail, 'summary', '作业说明');
          add(detail, 'p', i.description);
        }
        const actions = add(body, 'div', '', 'item-actions');
        const singleBtn = add(actions, 'button', '忽略此项', 'btn-xs');
        singleBtn.type = 'button';
        singleBtn.dataset.quick = 'single';
        singleBtn.onclick = () => openQuickIgnore('single', i, i.site);
        const seriesBtn = add(actions, 'button', '忽略同系列', 'btn-xs');
        seriesBtn.type = 'button';
        seriesBtn.dataset.quick = 'series';
        seriesBtn.onclick = () => openQuickIgnore('series', i, i.site);
        const courseBtn = add(actions, 'button', '忽略此课', 'btn-xs');
        courseBtn.type = 'button';
        courseBtn.dataset.quick = 'course';
        courseBtn.onclick = () => openQuickIgnore('course', i, i.site);

        add(row, 'time', i.due?.slice(0, 16).replace('T', ' ') || '未注明截止',
          i.due?.includes('T') && Date.parse(i.due) < Date.now() ? 'warn' : '');
      }
    }

    $('excluded-section').hidden = excludedRows.length === 0;
    $('excluded-summary').textContent = '已排除的作业（' + excludedRows.length + ' 项）';
    for (const i of excludedRows) {
      const row = add($('excluded-items'), 'article', '');
      const body = add(row, 'div', '', 'item-body');
      add(body, 'small', i.name + ' / ' + i.course);
      const link = add(body, 'a', i.title);
      link.href = i.url;
      link.target = '_blank';
      link.rel = 'noreferrer';
      if (i.reason) add(body, 'p', '命中规则：' + i.reason, 'excluded-reason');
      const matchedRule = i.ruleId ? currentRules.find(r => r.id === i.ruleId && r.enabled) : null;
      if (matchedRule) {
        const actions = add(body, 'div', '', 'item-actions');
        const disableBtn = add(actions, 'button', '停用对应规则', 'btn-xs');
        disableBtn.type = 'button';
        disableBtn.onclick = async () => {
          disableBtn.disabled = true;
          try {
            const next = currentRules.map(r => r.id === matchedRule.id ? { ...r, enabled: false } : r);
            await persistRules(next);
            setRulesStatus('已停用对应规则，作业已恢复至清单');
          } catch (e) {
            setRulesStatus(e.message, true);
            await render();
          }
        };
      }
      add(row, 'time', i.due?.slice(0, 16).replace('T', ' ') || '未注明截止');
    }
  } else {
    $('excluded-section').hidden = true;
  }

  renderRules();
  updateCourseDatalist();
  if ($('rule-dialog').open) updateDialogPreview();
}

for (const mode of ['preview', 'sync']) {
  $(mode).onclick = async () => {
    $('preview').disabled = $('sync').disabled = true;
    try {
      if (!await chrome.runtime.sendMessage(mode)) throw Error();
      await render();
    } catch {
      await render();
      $('outcome').textContent = '操作中断，请等刷新结束后重新预览';
    }
  };
}
$('auto').onchange = () => chrome.storage.local.set({ dailySync: $('auto').checked });
$('refresh').onclick = async () => {
  $('refresh').disabled = true;
  try {
    if (!await chrome.runtime.sendMessage('refresh')) throw Error();
    await render();
  } catch {
    $('time').textContent = '查询中断，请重试';
    $('refresh').disabled = false;
  }
};
$('save').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(latest, null, 2)], { type: 'application/json' }));
  a.download = 'thu-homework-' + latest.at + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};

$('add-rule').onclick = () => openRuleDialog({ mode: 'add' });
$('rule-cancel').onclick = () => $('rule-dialog').close();
for (const id of ['rule-platform', 'rule-course', 'rule-course-match', 'rule-match-type', 'rule-pattern', 'rule-enabled']) {
  $(id).addEventListener('input', updateDialogPreview);
  $(id).addEventListener('change', updateDialogPreview);
}

$('rule-form').onsubmit = async ev => {
  ev.preventDefault();
  const draft = readDialogRule();
  const valid = ExclusionRules.validateRule(draft);
  if (!valid.ok) {
    updateDialogPreview();
    return;
  }
  const isAdd = dialogState.mode !== 'edit';
  const doCleanup = isAdd && valid.rule.enabled && $('rule-cleanup').checked;
  const nextRules = isAdd
    ? [...currentRules, valid.rule]
    : currentRules.map(r => r.id === dialogState.editId ? valid.rule : r);
  $('rule-submit').disabled = true;
  try {
    const res = await persistRules(nextRules, doCleanup ? valid.rule : null);
    $('rule-dialog').close();
    if (doCleanup) {
      const outcome = formatCleanupOutcome(res.cleanup);
      setRulesStatus(outcome.text, outcome.warn);
    } else {
      setRulesStatus(isAdd ? '已添加排除规则' : '已保存规则修改');
    }
  } catch (e) {
    $('rule-error').textContent = e.message || '保存失败';
    $('rule-error').hidden = false;
    $('rule-submit').disabled = false;
  }
};

$('export-rules').onclick = () => {
  const json = ExclusionRules.exportRulesJson(currentRules);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  a.download = 'thu-homework-rules.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  setRulesStatus('已导出 ' + currentRules.length + ' 条规则');
};

$('import-rules').onclick = () => {
  $('import-rules-file').value = '';
  $('import-rules-file').click();
};

$('import-rules-file').onchange = async () => {
  const file = $('import-rules-file').files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = ExclusionRules.parseImportedRules(text);
    if (!parsed.ok) {
      setRulesStatus('导入失败：' + parsed.error, true);
      return;
    }
    pendingImport = parsed.rules;
    $('import-summary').textContent = '从文件解析到 ' + pendingImport.length + ' 条有效规则。请选择导入方式：';
    const box = $('import-preview');
    box.replaceChildren();
    for (const r of pendingImport.slice(0, 10)) {
      const row = add(box, 'div', '', 'preview-item');
      add(row, 'span', ExclusionRules.describeRule(r));
      add(row, 'small', r.enabled ? '启用' : '停用');
    }
    if (pendingImport.length > 10) {
      add(box, 'small', '… 其余 ' + (pendingImport.length - 10) + ' 条');
    }
    $('import-dialog').showModal();
  } catch {
    setRulesStatus('读取导入文件失败', true);
  }
};

$('import-cancel').onclick = () => {
  pendingImport = null;
  $('import-dialog').close();
};

$('import-merge').onclick = async () => {
  if (!pendingImport) return;
  try {
    const merged = ExclusionRules.mergeRules(currentRules, pendingImport);
    await persistRules(merged.rules);
    $('import-dialog').close();
    setRulesStatus('合并导入完成：新增 ' + merged.added + ' 条，更新状态 ' + merged.updated + ' 条');
  } catch (e) {
    setRulesStatus('导入失败：' + e.message, true);
  } finally {
    pendingImport = null;
  }
};

$('import-replace').onclick = async () => {
  if (!pendingImport) return;
  try {
    const count = pendingImport.length;
    await persistRules(pendingImport);
    $('import-dialog').close();
    setRulesStatus('已覆盖导入 ' + count + ' 条规则');
  } catch (e) {
    setRulesStatus('导入失败：' + e.message, true);
  } finally {
    pendingImport = null;
  }
};

function setTodoistDialogStatus(text, warn = false) {
  const el = $('todoist-dialog-status');
  el.textContent = text || '';
  el.className = warn ? 'warn' : 'muted';
  el.hidden = !text;
}

function clearTodoistDialogSecret() {
  todoistDialogState.verifiedToken = '';
  $('todoist-token').value = '';
}

function renderTodoistProjectsSelect() {
  const sel = $('todoist-project');
  sel.replaceChildren();
  const projects = todoistDialogState.projects;
  if (!projects.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = todoistDialogState.hasSavedToken || todoistDialogState.verifiedToken
      ? '暂无可用私人项目，可在下方新建'
      : '请先验证 Token 加载项目';
    sel.append(opt);
    sel.value = '';
    return;
  }
  for (const p of projects) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    sel.append(opt);
  }
  const hasSelected = projects.some(p => p.id === todoistDialogState.selectedProjectId);
  if (!hasSelected) {
    todoistDialogState.selectedProjectId = projects.find(p => p.name === '课程作业')?.id || projects[0].id;
  }
  sel.value = todoistDialogState.selectedProjectId;
}

function renderTodoistDialog() {
  const s = todoistDialogState;
  const isDirect = s.transport === 'direct';
  for (const radio of document.querySelectorAll('input[name="todoist-transport"]')) {
    radio.checked = radio.value === s.transport;
    radio.disabled = s.busy;
  }
  $('todoist-direct-panel').hidden = !isDirect;
  $('todoist-native-panel').hidden = isDirect;

  const hasUsableToken = !!(s.verifiedToken || (s.hasSavedToken && !s.replacingToken));
  $('todoist-saved-box').hidden = !s.hasSavedToken;
  $('todoist-saved-label').textContent = s.tokenHint
    ? '已在本机保存个人 API Token（' + s.tokenHint + '）'
    : '已在本机保存个人 API Token';
  $('todoist-token-box').hidden = s.hasSavedToken && !s.replacingToken;

  $('todoist-replace-token').disabled = s.busy;
  $('todoist-disconnect').disabled = s.busy;
  $('todoist-token').disabled = s.busy;
  $('todoist-verify').disabled = s.busy;
  $('todoist-refresh-projects').disabled = s.busy || !hasUsableToken;
  $('todoist-project').disabled = s.busy || !hasUsableToken || !s.projects.length;
  $('todoist-new-project').disabled = s.busy || !hasUsableToken;
  $('todoist-create-project').disabled = s.busy || !hasUsableToken;
  $('todoist-cancel').disabled = s.busy;

  renderTodoistProjectsSelect();
  $('todoist-save').disabled = s.busy || (isDirect && (!hasUsableToken || !s.selectedProjectId));
}

async function loadTodoistProjects(explicitToken = '') {
  todoistDialogState.busy = true;
  setTodoistDialogStatus('正在连接 Todoist 并读取私人项目…');
  renderTodoistDialog();
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'todoistFetchProjects',
      token: explicitToken || todoistDialogState.verifiedToken || ''
    });
    if (!res?.ok) {
      setTodoistDialogStatus(res?.error || '读取项目列表失败', true);
      return false;
    }
    if (explicitToken) {
      todoistDialogState.verifiedToken = explicitToken;
      todoistDialogState.tokenHint = res.tokenHint || todoistDialogState.tokenHint;
    }
    todoistDialogState.projects = Array.isArray(res.projects) ? res.projects : [];
    if (!todoistDialogState.projects.some(p => p.id === todoistDialogState.selectedProjectId)) {
      todoistDialogState.selectedProjectId = res.defaultProjectId || '';
    }
    if (todoistDialogState.projects.length) {
      setTodoistDialogStatus('验证成功，共加载 ' + todoistDialogState.projects.length + ' 个私人项目。');
    } else {
      setTodoistDialogStatus('验证成功，但当前账户下暂无可用私人项目，请先在下方新建。');
    }
    return true;
  } catch {
    setTodoistDialogStatus('连接 Todoist 失败，请稍后重试', true);
    return false;
  } finally {
    todoistDialogState.busy = false;
    renderTodoistDialog();
  }
}

async function openTodoistDialog() {
  try {
    const st = await chrome.runtime.sendMessage({ type: 'todoistGetStatus' });
    if (st?.ok && st.config) {
      todoistStatus = { config: st.config, hasToken: !!st.hasToken, tokenHint: st.tokenHint || '' };
    }
  } catch { /* Fall back to cached status. */ }

  todoistDialogState = {
    transport: todoistStatus.config.transport,
    hasSavedToken: todoistStatus.hasToken,
    tokenHint: todoistStatus.tokenHint,
    replacingToken: !todoistStatus.hasToken,
    verifiedToken: '',
    projects: todoistStatus.config.projectId && todoistStatus.config.projectName
      ? [{ id: todoistStatus.config.projectId, name: todoistStatus.config.projectName }]
      : [],
    selectedProjectId: todoistStatus.config.projectId || '',
    busy: false
  };
  $('todoist-token').value = '';
  $('todoist-new-project').value = '';
  setTodoistDialogStatus('');
  renderTodoistDialog();
  if (!$('todoist-dialog').open) $('todoist-dialog').showModal();
  if (todoistDialogState.transport === 'direct' && todoistDialogState.hasSavedToken) {
    await loadTodoistProjects();
  }
}

$('todoist-connect').onclick = () => openTodoistDialog();

for (const radio of document.querySelectorAll('input[name="todoist-transport"]')) {
  radio.onchange = async () => {
    todoistDialogState.transport = radio.value === 'direct' ? 'direct' : 'native';
    setTodoistDialogStatus('');
    renderTodoistDialog();
    if (todoistDialogState.transport === 'direct' &&
        todoistDialogState.hasSavedToken &&
        !todoistDialogState.replacingToken &&
        todoistDialogState.projects.length <= 1) {
      await loadTodoistProjects();
    }
  };
}

$('todoist-replace-token').onclick = () => {
  todoistDialogState.replacingToken = true;
  todoistDialogState.verifiedToken = '';
  $('todoist-token').value = '';
  setTodoistDialogStatus('请输入新的个人 API Token 并点击「验证并加载项目」。');
  renderTodoistDialog();
  $('todoist-token').focus();
};

$('todoist-token').addEventListener('input', () => {
  if (todoistDialogState.verifiedToken && $('todoist-token').value.trim() !== todoistDialogState.verifiedToken) {
    todoistDialogState.verifiedToken = '';
    renderTodoistDialog();
  }
});

$('todoist-verify').onclick = async () => {
  const token = $('todoist-token').value.trim();
  if (!token) {
    setTodoistDialogStatus('请先粘贴 Todoist 个人 API Token', true);
    $('todoist-token').focus();
    return;
  }
  await loadTodoistProjects(token);
};

$('todoist-refresh-projects').onclick = async () => {
  await loadTodoistProjects();
};

$('todoist-project').onchange = () => {
  todoistDialogState.selectedProjectId = $('todoist-project').value;
  renderTodoistDialog();
};

$('todoist-create-project').onclick = async () => {
  const name = $('todoist-new-project').value.trim();
  if (!name) {
    setTodoistDialogStatus('请先输入要新建的私人项目名称', true);
    $('todoist-new-project').focus();
    return;
  }
  todoistDialogState.busy = true;
  setTodoistDialogStatus('正在创建私人项目「' + name + '」…');
  renderTodoistDialog();
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'todoistCreateProject',
      token: todoistDialogState.verifiedToken || '',
      name
    });
    if (!res?.ok) {
      setTodoistDialogStatus(res?.error || '新建项目失败', true);
      return;
    }
    todoistDialogState.projects = Array.isArray(res.projects) ? res.projects : todoistDialogState.projects;
    if (res.project?.id) todoistDialogState.selectedProjectId = res.project.id;
    $('todoist-new-project').value = '';
    setTodoistDialogStatus('已新建并选中私人项目「' + (res.project?.name || name) + '」。');
  } catch {
    setTodoistDialogStatus('新建项目失败，请稍后重试', true);
  } finally {
    todoistDialogState.busy = false;
    renderTodoistDialog();
  }
};

$('todoist-disconnect').onclick = async () => {
  todoistDialogState.busy = true;
  setTodoistDialogStatus('正在清除本机保存的 Token…');
  renderTodoistDialog();
  try {
    const res = await chrome.runtime.sendMessage({ type: 'todoistDisconnect' });
    if (!res?.ok) {
      setTodoistDialogStatus(res?.error || '断开失败', true);
      return;
    }
    todoistStatus = { config: res.config, hasToken: false, tokenHint: '' };
    todoistDialogState.hasSavedToken = false;
    todoistDialogState.tokenHint = '';
    todoistDialogState.replacingToken = true;
    todoistDialogState.verifiedToken = '';
    todoistDialogState.projects = [];
    todoistDialogState.selectedProjectId = '';
    $('todoist-token').value = '';
    setTodoistDialogStatus('已断开并清除本机保存的 Todoist API Token。');
    await render();
  } catch {
    setTodoistDialogStatus('断开连接失败，请稍后重试', true);
  } finally {
    todoistDialogState.busy = false;
    renderTodoistDialog();
  }
};

$('todoist-cancel').onclick = () => {
  clearTodoistDialogSecret();
  $('todoist-dialog').close();
};

$('todoist-dialog').addEventListener('close', () => {
  clearTodoistDialogSecret();
});

$('todoist-form').onsubmit = async ev => {
  ev.preventDefault();
  const s = todoistDialogState;
  todoistDialogState.busy = true;
  setTodoistDialogStatus(s.transport === 'direct' ? '正在核验所选私人项目并保存…' : '正在保存连接方式…');
  renderTodoistDialog();
  try {
    const payload = s.transport === 'direct'
      ? {
          type: 'todoistSaveConfig',
          transport: 'direct',
          token: s.verifiedToken || '',
          projectId: s.selectedProjectId
        }
      : { type: 'todoistSaveConfig', transport: 'native' };
    const res = await chrome.runtime.sendMessage(payload);
    if (!res?.ok) {
      setTodoistDialogStatus(res?.error || '保存失败', true);
      return;
    }
    todoistStatus = { config: res.config, hasToken: !!res.hasToken, tokenHint: res.tokenHint || '' };
    clearTodoistDialogSecret();
    await render();
    $('todoist-dialog').close();
  } catch {
    setTodoistDialogStatus('保存失败，请稍后重试', true);
  } finally {
    todoistDialogState.busy = false;
    renderTodoistDialog();
  }
};

let bridgeCheckAt = 0;
let bridgeConnected = null;

function renderBridgeBadge() {
  const el = $('todofly-link-badge');
  const btn = $('todofly-link');
  if (el) {
    if (bridgeConnected === true) {
      el.textContent = 'TodoFly 已连接';
      el.className = 'tag';
      el.hidden = false;
    } else if (todoistStatus.config.transport === 'native' && bridgeConnected === false) {
      el.textContent = '未连上 TodoFly';
      el.className = 'tag tag-warn';
      el.hidden = false;
    } else {
      el.hidden = true;
    }
  }
  if (btn) {
    btn.textContent = bridgeConnected === true ? '重新联动' : '一键联动 TodoFly';
  }
}

async function checkBridgeStatus(reconnect = false) {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'bridgeStatus', reconnect });
    if (res?.ok) {
      bridgeConnected = !!res.connected;
      renderBridgeBadge();
    }
  } catch {}
}

function openTodoFlyLink() {
  const id = String(chrome.runtime?.id || '');
  if (!/^[a-p]{32}$/.test(id)) return;
  const link = document.createElement('a');
  link.href = 'todofly://link?ext=' + id;
  link.rel = 'noreferrer';
  link.click();
}

if ($('todofly-link')) $('todofly-link').onclick = openTodoFlyLink;
if ($('todoist-native-link')) $('todoist-native-link').onclick = openTodoFlyLink;

function refreshBridgeOnFocus() {
  if (Date.now() - bridgeCheckAt < 1500) return;
  bridgeCheckAt = Date.now();
  checkBridgeStatus(true);
}
window.addEventListener('focus', refreshBridgeOnFocus);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshBridgeOnFocus();
});

chrome.storage.onChanged.addListener(render);
render();
checkBridgeStatus(true);
