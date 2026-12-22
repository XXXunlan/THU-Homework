'use strict';
(function initTodoistDirect(root) {
  const API_BASE = 'https://api.todoist.com/api/v1/';
  const P3 = 2;
  const DATE_LABEL = '截止（北京时间）：';
  const DATE_LINE = /^截止（北京时间）：(?:\d{4}-\d\d-\d\d(?: \d\d:\d\d)?|未注明)(?=\r?$)/m;
  const ID_RE = /^[a-zA-Z0-9]+$/;
  const SAFE_SEGMENT_RE = /^[\w-]+$/;
  const TOKEN_RE = /^[\x21-\x7e]{10,512}$/;
  const CONTROL_RE = /[\u0000-\u001f\u007f]/;
  const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
  const DATETIME_BJ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/;
  const TZ_OFFSET_RE = /(Z|[+-]\d\d:\d\d)$/;
  const DAY_MS = 86400 * 1000;

  class SyncError extends Error {
    constructor(message) {
      super(message);
      this.name = 'SyncError';
    }
  }

  function validateToken(raw) {
    const token = typeof raw === 'string' ? raw.trim() : '';
    if (!TOKEN_RE.test(token)) {
      throw new SyncError('请粘贴完整的 Todoist 个人 API Token');
    }
    return token;
  }

  function maskToken(raw) {
    const token = typeof raw === 'string' ? raw.trim() : '';
    if (token.length < 4) return '';
    return '••••' + token.slice(-4);
  }

  function validateProjectId(projectId) {
    const id = typeof projectId === 'string' ? projectId.trim() : '';
    if (!ID_RE.test(id)) throw new SyncError('Todoist 项目 ID 无效');
    return id;
  }

  function validateProjectName(raw) {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name || name.length > 120 || CONTROL_RE.test(name)) {
      throw new SyncError('项目名称不能为空，且长度不超过 120 字');
    }
    return name;
  }

  function isValidCalendarDate(y, m, d) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  function validateDue(due) {
    if (due == null) return;
    if (typeof due !== 'string') throw new SyncError('作业截止格式异常');
    if (DATE_ONLY_RE.test(due)) {
      const [y, m, d] = due.split('-').map(Number);
      if (!isValidCalendarDate(y, m, d)) throw new SyncError('作业截止格式异常');
      return;
    }
    if (DATETIME_BJ_RE.test(due)) {
      const y = Number(due.slice(0, 4));
      const m = Number(due.slice(5, 7));
      const d = Number(due.slice(8, 10));
      const hh = Number(due.slice(11, 13));
      const mm = Number(due.slice(14, 16));
      const ss = Number(due.slice(17, 19));
      if (!isValidCalendarDate(y, m, d) || hh > 23 || mm > 59 || ss > 59) {
        throw new SyncError('作业截止格式异常');
      }
      if (!Number.isFinite(Date.parse(due))) throw new SyncError('作业截止格式异常');
      return;
    }
    throw new SyncError('作业截止格式异常');
  }

  function validateItem(item, learn, closing=false) {
    if (!item || typeof item !== 'object') throw new SyncError('作业名称或来源标识异常，请重新抓取');
    const course = typeof item.course === 'string' ? item.course : '';
    const title = typeof item.title === 'string' ? item.title : '';
    const courseId = item.courseId == null ? '' : String(item.courseId);
    const sourceId = item.sourceId == null ? '' : String(item.sourceId);
    const submitId = item.submitId == null ? '' : String(item.submitId);
    const oj = learn === 'oj';
    const expected = oj ? 'oj:' + sourceId : learn ? 'wl:' + sourceId : 'yk:' + courseId + ':' + title;
    if ((oj && !/^[1-9]\d*:[1-9]\d*$/.test(courseId+':'+sourceId)) ||
        (item.ojKey!=null && (learn!==true || course!=='程序设计基础' || !/^[1-9]\d*:oj:[1-9]\d*$/.test(item.ojCourseId+':'+item.ojKey))) ||
        (item.wlKey!=null && (!closing || course!=='程序设计基础' || !/^wl:[\w-]+$/.test(item.wlKey)))) {
      throw new SyncError('OJ 来源标识异常');
    }
    const name = course + '｜' + title;
    if (item.key !== expected ||
        !SAFE_SEGMENT_RE.test(courseId) ||
        !SAFE_SEGMENT_RE.test(sourceId) ||
        (submitId && !SAFE_SEGMENT_RE.test(submitId)) ||
        !course.trim() || !title.trim() ||
        CONTROL_RE.test(course) || CONTROL_RE.test(title) ||
        name.length > 500) {
      throw new SyncError('作业名称或来源标识异常，请重新抓取');
    }
    validateDue(item.due);
    return {
      course,
      title,
      courseId,
      sourceId,
      submitId: submitId || null,
      key: item.key,
      keys: [item.key,item.ojKey,item.wlKey].filter(Boolean),
      linked: oj || !!item.ojKey,
      closing,
      due: item.due ?? null,
      name,
      deadline: item.due == null ? '未注明' : item.due.slice(0, Math.min(16, item.due.length)).replace('T', ' ')
    };
  }

  function normalizeName(name) {
    return String(name ?? '').normalize('NFKC').replace(/\s+/g, '').toUpperCase();
  }

  function isMarked(task, key) {
    return String(task.description ?? '').split('\n').some(line => line.trim() === '同步标识：' + key);
  }

  function hasOtherSyncMarker(task, key) {
    const expected = '同步标识：' + key;
    for (const raw of String(task.description ?? '').split('\n')) {
      const line = raw.trim();
      if (line.startsWith('同步标识：') && line !== expected) return true;
    }
    return false;
  }

  function toBeijingMinute(ms) {
    const d = new Date(ms + 8 * 3600 * 1000);
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }

  function taskDeadline(task) {
    if (!task.due) return null;
    let value = task.due.datetime ?? task.due.date;
    if (value == null) throw new SyncError('Todoist 截止字段缺失');
    value = String(value);
    if (value.length === 10) return value;
    if (!TZ_OFFSET_RE.test(value)) {
      const tz = task.due.timezone;
      if (tz && tz !== 'Asia/Shanghai' && tz !== 'Asia/Chongqing') {
        throw new SyncError('遇到非北京时间的浮动截止，请核对');
      }
      value += '+08:00';
    }
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) throw new SyncError('Todoist 截止格式异常');
    return toBeijingMinute(ms);
  }

  function setDue(patch, item) {
    if (item.due == null) return;
    if (item.due.length === 10) {
      patch.due_date = item.due;
    } else {
      const ms = Date.parse(item.due);
      patch.due_datetime = new Date(ms).toISOString().slice(0, 19) + 'Z';
    }
  }

  function formatUtcStamp(ms) {
    return new Date(ms).toISOString().slice(0, 19) + 'Z';
  }

  async function sha256Base64(text) {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const arr = new Uint8Array(digest);
    let binary = '';
    for (let i = 0; i < arr.length; i++) binary += String.fromCharCode(arr[i]);
    return btoa(binary);
  }

  function buildUrl(path) {
    if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('://')) {
      throw new SyncError('Todoist 请求路径无效');
    }
    const url = new URL(path, API_BASE);
    if (url.origin !== 'https://api.todoist.com' || !url.pathname.startsWith('/api/v1/')) {
      throw new SyncError('Todoist 请求地址超出允许范围');
    }
    return url.toString();
  }

  function httpError(stage, status) {
    if (status === 401) return new SyncError('Todoist Token 无效或已失效，请在连接设置中重新验证');
    if (status === 403) return new SyncError(stage + ' 失败，无权访问（HTTP 403）');
    if (status === 404) return new SyncError(stage + ' 失败，目标项目或任务不存在（HTTP 404）');
    if (status === 429) return new SyncError('Todoist 请求过于频繁（HTTP 429），请稍后重试');
    return new SyncError(stage + ' 失败，HTTP ' + status);
  }

  async function apiRequest(token, path, opts = {}) {
    const safeToken = validateToken(token);
    const url = buildUrl(path);
    const method = opts.method || (opts.body !== undefined ? 'POST' : 'GET');
    const stage = opts.stage || (method === 'GET' ? '读取 ' + path.split('?')[0] : method === 'DELETE' ? '删除任务' : '写入任务');
    const fetchFn = opts.fetchImpl || globalThis.fetch;
    if (typeof fetchFn !== 'function') throw new SyncError('当前环境不支持网络请求');

    const headers = {
      Authorization: 'Bearer ' + safeToken,
      Accept: 'application/json'
    };
    let payload;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(opts.body);
    }

    let response;
    try {
      const init = {
        method,
        headers,
        body: payload,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store'
      };
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        init.signal = AbortSignal.timeout(opts.timeoutMs ?? 20000);
      }
      response = await fetchFn(url, init);
    } catch {
      throw new SyncError(stage + ' 失败，网络异常或请求超时');
    }

    if (opts.allowStatuses && opts.allowStatuses.includes(response.status)) {
      return { status: response.status, data: null };
    }
    if (!response.ok) throw httpError(stage, response.status);
    if (opts.expectEmpty || response.status === 204) return { status: response.status, data: null };

    let data;
    try {
      data = await response.json();
    } catch {
      throw new SyncError(stage + ' 失败，返回格式无法解析');
    }
    return { status: response.status, data };
  }

  async function listPrivateProjects(token, opts = {}) {
    const safeToken = validateToken(token);
    const byId = new Map();
    const seenCursors = new Set();
    let cursor = null;

    for (let pageIndex = 0; pageIndex < 100; pageIndex++) {
      const path = 'projects?limit=200' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
      const { data } = await apiRequest(safeToken, path, { ...opts, stage: '读取项目列表' });
      const rows = Array.isArray(data) ? data : data?.results;
      if (!Array.isArray(rows)) throw new SyncError('Todoist 项目列表格式异常');

      for (const p of rows) {
        if (!p || typeof p !== 'object') continue;
        const pid = p.id == null ? '' : String(p.id);
        const name = typeof p.name === 'string' ? p.name.trim() : '';
        const shared = p.is_shared ?? p.shared;
        if (!ID_RE.test(pid) || !name) continue;
        if (shared !== false) continue;
        if (p.is_archived || p.is_deleted) continue;
        if (p.inbox_project || p.is_inbox_project) continue;
        if (!byId.has(pid)) {
          byId.set(pid, {
            id: pid,
            name,
            createdAt: typeof p.created_at === 'string' ? p.created_at : null
          });
        }
      }

      cursor = Array.isArray(data) ? null : (data.next_cursor || null);
      if (!cursor) break;
      if (seenCursors.has(cursor)) throw new SyncError('Todoist 项目分页游标重复');
      seenCursors.add(cursor);
    }

    const projects = [...byId.values()];
    projects.sort((a, b) => {
      const aPreferred = a.name === '课程作业' ? 0 : 1;
      const bPreferred = b.name === '课程作业' ? 0 : 1;
      return aPreferred - bPreferred;
    });
    const defaultProjectId = projects.find(p => p.name === '课程作业')?.id || projects[0]?.id || '';
    return { projects, defaultProjectId, tokenHint: maskToken(safeToken) };
  }

  async function createPrivateProject(token, rawName, opts = {}) {
    const safeToken = validateToken(token);
    const name = validateProjectName(rawName);
    const { data } = await apiRequest(safeToken, 'projects', {
      ...opts,
      method: 'POST',
      body: { name },
      stage: '新建项目'
    });
    const pid = data?.id == null ? '' : String(data.id);
    const shared = data?.is_shared ?? data?.shared;
    if (!ID_RE.test(pid) || shared !== false || data.is_archived || data.is_deleted) {
      throw new SyncError('新建项目返回结果异常，请刷新项目列表确认');
    }
    return {
      id: pid,
      name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : name,
      createdAt: typeof data.created_at === 'string' ? data.created_at : null
    };
  }

  async function checkProject(token, projectId, opts = {}) {
    const pid = validateProjectId(projectId);
    const { data: info } = await apiRequest(token, 'projects/' + pid, { ...opts, stage: '核验项目' });
    const shared = info?.is_shared ?? info?.shared;
    if (!info || info.id !== pid || shared !== false || info.is_archived || info.is_deleted) {
      throw new SyncError('请核对所选 Todoist 项目的私有和未归档状态');
    }
    const now = typeof opts.now === 'function' ? opts.now() : Date.now();
    let createdAtMs;
    if (info.created_at) {
      createdAtMs = Date.parse(info.created_at);
      if (!Number.isFinite(createdAtMs)) throw new SyncError('Todoist 项目创建时间格式异常');
    } else {
      createdAtMs = now - 365 * DAY_MS;
    }
    return {
      id: pid,
      name: typeof info.name === 'string' && info.name.trim() ? info.name.trim() : '课程作业',
      createdAtMs
    };
  }

  async function fetchTaskPages(token, projectId, path, completed, all, opts) {
    let cursor = null;
    const seen = new Set();
    for (let pageIndex = 0; pageIndex < 200; pageIndex++) {
      const fullPath = path + (cursor == null ? '' : '&cursor=' + encodeURIComponent(cursor));
      const { data: page } = await apiRequest(token, fullPath, opts);
      const tasks = completed ? page?.items : page?.results;
      if (!Array.isArray(tasks)) throw new SyncError('Todoist 列表格式变化，已停止');
      for (const item of tasks) {
        if (!item || item.project_id !== projectId ||
            typeof item.content !== 'string' || !item.content.trim() ||
            !ID_RE.test(String(item.id ?? ''))) {
          throw new SyncError('Todoist 任务字段异常');
        }
        all.set(item.id, item);
      }
      cursor = page.next_cursor || null;
      if (!cursor) return;
      if (seen.has(cursor)) throw new SyncError('Todoist 分页游标重复');
      seen.add(cursor);
    }
    throw new SyncError('Todoist 分页超限');
  }

  async function listTasks(token, projectId, completed, createdAtMs, opts = {}) {
    const all = new Map();
    const query = '?project_id=' + projectId + '&limit=200';
    if (!completed) {
      await fetchTaskPages(token, projectId, 'tasks' + query, false, all, opts);
    } else {
      const now = typeof opts.now === 'function' ? opts.now() : Date.now();
      const until = now + 2000;
      if (createdAtMs >= until) throw new SyncError('请检查本机时钟');
      const windowMs = 80 * DAY_MS;
      for (let from = createdAtMs - 1000; from < until; from += windowMs) {
        const to = Math.min(from + windowMs + 1000, until);
        const path = 'tasks/completed/by_completion_date' + query +
          '&since=' + formatUtcStamp(from) + '&until=' + formatUtcStamp(to);
        await fetchTaskPages(token, projectId, path, true, all, opts);
      }
    }
    return [...all.values()];
  }

  async function writeTask(token, id, fields, opts = {}) {
    const target = id == null ? 'tasks' : 'tasks/' + id;
    const { data: task } = await apiRequest(token, target, {
      ...opts,
      method: 'POST',
      body: fields,
      stage: '写入任务'
    });
    if (!task || !ID_RE.test(String(task.id ?? '')) || (id != null && task.id !== id)) {
      throw new SyncError('写入返回的任务编号异常');
    }
    const { data: verified } = await apiRequest(token, 'tasks/' + task.id, {
      ...opts,
      method: 'GET',
      stage: '回读任务'
    });
    return verified;
  }

  async function deleteTask(token, id, opts = {}) {
    if (!id || !ID_RE.test(String(id))) throw new SyncError('待清理的任务编号异常');
    await apiRequest(token, 'tasks/' + id, {
      ...opts,
      method: 'DELETE',
      expectEmpty: true,
      stage: '删除任务'
    });
    const check = await apiRequest(token, 'tasks/' + id, {
      ...opts,
      method: 'GET',
      allowStatuses: [404, 410],
      stage: '删除回读'
    });
    if (check.status === 404 || check.status === 410) return;
    if (check.data && check.data.is_deleted === true) return;
    throw new SyncError('删除后回读仍存在');
  }

  function identity(name) {
    return normalizeName(name).replace(/^程序设计基础\|第(.+)次作业$/, '程序设计基础|作业$1');
  }

  function markers(t) {
    return String(t.description??'').split('\n').map(s=>s.trim()).filter(s=>s.startsWith('同步标识：'));
  }

  function matches(t,item) {
    if (item.keys.some(k=>isMarked(t,k))) return true;
    if (!item.key.startsWith('oj:') || item.keys.length!==1 || item.course!=='程序设计基础' ||
        !item.due || identity(t.content)!==identity(item.name) || taskDeadline(t)!==item.deadline) return false;
    const lines=markers(t);
    return lines.length===1 && /^同步标识：wl:[\w-]+$/.test(lines[0]);
  }

  function conflict(t,item) {
    if (!item.linked) return false;
    const lines=markers(t);
    return lines.filter(s=>s.startsWith('同步标识：wl:')).length>1 ||
      lines.some(s=>!item.keys.some(k=>s==='同步标识：'+k) &&
        !(item.keys.length===1 && item.key.startsWith('oj:') && /^同步标识：wl:[\w-]+$/.test(s)));
  }

  async function closeTask(token, original, pid, createdAtMs, opts) {
    const path='tasks/'+original.id;
    const {data:t}=await apiRequest(token,path,opts);
    if (!t || t.id!==original.id || t.project_id!==pid || t.is_deleted || t.checked || t.completed_at ||
        t.description!==original.description || t.content!==original.content || t.due?.is_recurring ||
        taskDeadline(t)!==taskDeadline(original)) throw new SyncError('待完成任务已变化');
    await apiRequest(token,path+'/close',{...opts,method:'POST',expectEmpty:true,stage:'完成任务'});
    const done=await listTasks(token,pid,true,createdAtMs,opts);
    if (!done.some(x=>x.id===original.id)) throw new SyncError('完成后未在已完成列表中找到任务');
  }

  function planItem(plan, projectId, item, collision, active, done) {
    const open = active.filter(x => matches(x,item));
    if (item.closing && !open.length) return;
    const row = { name: item.name, deadline: item.deadline, action: 'review', changes: null, id: null };
    plan.rows.push(row);
    const closed = done.some(x => matches(x,item));
    if (collision || open.length > 1 || (closed && open.length > 0)) {
      plan.review++;
      return;
    }
    if (closed) {
      row.action = 'completed';
      plan.completed++;
      return;
    }
    const patch = {};
    if (open.length === 0) {
      const normalized = identity(item.name);
      if (active.concat(done).some(t => identity(t.content) === normalized)) {
        plan.review++;
        return;
      }
      patch.content = item.name;
      patch.project_id = projectId;
      patch.priority = P3;
      patch.description = '来源：' + (item.key.startsWith('oj:') ? 'Tyche OJ' : item.key.startsWith('wl:') ? '网络学堂' : '雨课堂') +
        '\n' + DATE_LABEL + item.deadline + item.keys.map(k=>'\n同步标识：'+k).join('');
      setDue(patch, item);
      plan.create++;
      row.action = 'create';
    } else {
      const task = open[0];
      if (task.due?.is_recurring || conflict(task,item)) {
        plan.review++;
        return;
      }
      row.id = task.id;
      if (item.closing) {
        row.action='close';
        plan.close++;
        return;
      }
      if (task.priority !== P3) patch.priority = P3;
      let desc = String(task.description ?? '');
      if (item.due != null) {
        if (taskDeadline(task) !== item.deadline) setDue(patch, item);
        desc = desc.replace(DATE_LINE, DATE_LABEL + item.deadline);
      }
      for(const key of item.keys) if(!isMarked(task,key)) desc+='\n同步标识：'+key;
      if(desc!==task.description) patch.description=desc;
      if (Object.keys(patch).length === 0) {
        row.action = 'same';
        plan.same++;
        return;
      }
      row.action = 'update';
      plan.update++;
    }
    row.changes = patch;
  }

  function isVerified(task, row, projectId) {
    if (!task || typeof task !== 'object') return false;
    const fields = row.changes || {};
    return task.project_id === projectId &&
      task.priority === P3 &&
      (!('content' in fields) || task.content === fields.content) &&
      (!('description' in fields) || task.description === fields.description) &&
      (row.deadline === '未注明' || taskDeadline(task) === row.deadline);
  }

  async function runSync(token, projectId, report, mode, proof, opts = {}) {
    if (mode !== 'preview' && mode !== 'sync' && mode !== 'auto') {
      throw new SyncError('未知操作');
    }
    const safeToken = validateToken(token);
    const pid = validateProjectId(projectId);
    if (!report || !report.results) throw new SyncError('缺少作业报告数据');

    const now = typeof opts.now === 'function' ? opts.now() : Date.now();
    const age = now - Number(report.at);
    if ((mode === 'sync' || mode === 'auto') && (!Number.isFinite(age) || age > 3600000 || age < -60000)) {
      throw new SyncError('本轮作业已超过一小时或本机时钟异常，请立即刷新');
    }

    const plan = {
      mode,
      fingerprint: null,
      create: 0,
      update: 0,
      close: 0,
      same: 0,
      completed: 0,
      review: 0,
      verified: 0,
      deleted: 0,
      notFound: 0,
      skipped: [],
      rows: []
    };

    const items = [];
    const oj=report.results.oj;
    const fresh=oj?.status==='ok' && !oj.cached && Array.isArray(oj.items) &&
      now-oj.at>=-60000 && now-oj.at<=3600000;
    let any=false;
    for (const site of ['learn', 'rain', 'oj']) {
      const source = report.results[site];
      if(site==='oj' && !oj) continue;
      if (!source || source.status !== 'ok' || !Array.isArray(source.items) || (site==='oj' && !fresh)) {
        plan.skipped.push(site==='oj' ? 'OJ' : site === 'learn' ? '网络学堂' : '雨课堂');
        continue;
      }
      any=true;
      for (const rawItem of source.items) {
        if(rawItem.ojKey && !fresh) continue;
        items.push(validateItem(rawItem, site==='oj'?'oj':site === 'learn'));
      }
    }
    if(!any) throw new SyncError('所有平台都未完整读取，未同步');
    if(fresh) for(const item of oj.completed??[]) {
      if(Number.isInteger(item.total) && item.total>0 && item.passed===item.total)
        items.push(validateItem(item,'oj',true));
    }

    const project = await checkProject(safeToken, pid, opts);
    plan.projectId = project.id;
    plan.projectName = project.name;

    const active = await listTasks(safeToken, pid, false, project.createdAtMs, opts);
    const done = await listTasks(safeToken, pid, true, project.createdAtMs, opts);

    for (const x of items) {
      const collision = items.some(y => y !== x && (y.keys.some(k=>x.keys.includes(k)) || identity(x.name)===identity(y.name)));
      planItem(plan, pid, x, collision, active, done);
    }

    for (const row of plan.rows.filter(r => r.action === 'update' || r.action==='close')) {
      if (plan.rows.filter(r => r.id === row.id).length > 1) {
        plan[row.action]--;
        row.action = 'review';
        row.changes = null;
        plan.review++;
      }
    }

    const fingerprintData = JSON.stringify({
      at: report.at,
      project: pid,
      skipped: plan.skipped,
      rows: plan.rows
    });
    plan.fingerprint = await sha256Base64(fingerprintData);

    if (mode === 'preview') return plan;
    if (mode !== 'auto' && (mode !== 'sync' || proof !== plan.fingerprint)) {
      throw new SyncError('同步清单已变化，请重新预览');
    }

    for (const row of plan.rows.filter(r => r.changes != null || r.action==='close')) {
      try {
        if(row.action==='close') {
          await closeTask(safeToken,active.find(x=>x.id===row.id),pid,project.createdAtMs,opts);
          plan.verified++;
          continue;
        }
        const task = await writeTask(safeToken, row.id, row.changes, opts);
        if (!isVerified(task, row, pid)) throw new SyncError('写入后回读不一致');
        plan.verified++;
      } catch (e) {
        throw new SyncError(
          '已核验 ' + plan.verified + ' 项。' +
          (e instanceof SyncError ? e.message : '写入或回读中断') +
          '，请先重新预览确认结果'
        );
      }
    }

    return plan;
  }

  async function runCleanup(token, projectId, report, opts = {}) {
    const safeToken = validateToken(token);
    const pid = validateProjectId(projectId);
    if (!report || !report.results) throw new SyncError('缺少待清理作业清单');

    const plan = {
      mode: 'cleanup',
      fingerprint: null,
      create: 0,
      update: 0,
      same: 0,
      completed: 0,
      review: 0,
      verified: 0,
      deleted: 0,
      notFound: 0,
      skipped: [],
      rows: []
    };

    const items = [];
    const seenKeys = new Set();
    for (const site of ['learn', 'rain']) {
      const source = report.results[site];
      if (!source || !Array.isArray(source.items)) continue;
      for (const rawItem of source.items) {
        const valid = validateItem(rawItem, site === 'learn');
        if (seenKeys.has(valid.key)) continue;
        seenKeys.add(valid.key);
        items.push(valid);
      }
    }
    if (items.length === 0) return plan;

    const project = await checkProject(safeToken, pid, opts);
    plan.projectId = project.id;
    plan.projectName = project.name;

    const active = await listTasks(safeToken, pid, false, project.createdAtMs, opts);

    for (const item of items) {
      const row = { name: item.name, deadline: item.deadline, action: 'notFound', changes: null, id: null };
      plan.rows.push(row);
      const open = active.filter(x => isMarked(x, item.key));
      if (open.length === 0) {
        plan.notFound++;
        continue;
      }
      if (open.length > 1) {
        row.action = 'review';
        plan.review++;
        continue;
      }
      const task = open[0];
      row.id = task.id;
      if ((task.due && task.due.is_recurring) || hasOtherSyncMarker(task, item.key)) {
        row.action = 'review';
        plan.review++;
        continue;
      }
      row.action = 'delete';
    }

    for (const row of plan.rows.filter(r => r.action === 'delete')) {
      if (plan.rows.filter(r => r.id === row.id).length > 1) {
        row.action = 'review';
        plan.review++;
      }
    }

    for (const row of plan.rows.filter(r => r.action === 'delete')) {
      try {
        await deleteTask(safeToken, row.id, opts);
        plan.deleted++;
        plan.verified++;
      } catch (e) {
        throw new SyncError(
          '已清理 ' + plan.verified + ' 项。' +
          (e instanceof SyncError ? e.message : '删除或回读中断') +
          '，请检查 Todoist 后重试'
        );
      }
    }

    return plan;
  }

  const api = {
    API_BASE,
    SyncError,
    validateToken,
    maskToken,
    validateProjectId,
    validateProjectName,
    validateItem,
    listPrivateProjects,
    createPrivateProject,
    checkProject,
    runSync,
    runCleanup
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.TodoistDirect = api;
  }
})(typeof self !== 'undefined' ? self : globalThis);
