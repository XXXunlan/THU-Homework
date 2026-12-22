import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = require('../extension/todoist.js');

const VALID_TOKEN = 'test_tok_1234567890abcdef';

function createMockTodoist(initial = {}) {
  let seq = 0;
  const state = {
    token: initial.token ?? VALID_TOKEN,
    projects: initial.projects ?? [
      { id: 'inbox1', name: 'Inbox', is_shared: false, is_archived: false, is_deleted: false, inbox_project: true, created_at: '2026-01-01T00:00:00Z' },
      { id: 'sh1', name: '共享项目', is_shared: true, is_archived: false, is_deleted: false, created_at: '2026-01-01T00:00:00Z' },
      { id: 'ar1', name: '归档项目', is_shared: false, is_archived: true, is_deleted: false, created_at: '2026-01-01T00:00:00Z' },
      { id: 'p2', name: '日常杂项', is_shared: false, is_archived: false, is_deleted: false, created_at: '2026-06-01T00:00:00Z' },
      { id: 'p1', name: '课程作业', is_shared: false, is_archived: false, is_deleted: false, created_at: new Date(Date.now() - 90 * 86400 * 1000).toISOString() }
    ],
    open: initial.open ?? [],
    closed: initial.closed ?? [],
    posts: 0,
    reads: 0,
    deletes: 0,
    repeatCursor: false,
    wrongReadback: false,
    softDelete: false,
    deleteSticky: false,
    forceStatus: null,
    requests: []
  };

  function jsonRes(body, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body
    };
  }

  async function fetchImpl(url, init = {}) {
    assert.equal(init.redirect, 'error', 'must forbid redirects');
    assert.equal(init.credentials, 'omit', 'must omit cookies');
    assert.ok(url.startsWith('https://api.todoist.com/api/v1/'), 'must target official API v1');
    state.requests.push({ url, method: init.method || 'GET' });

    if (state.forceStatus) {
      return jsonRes({ error: 'forced' }, state.forceStatus);
    }
    if (init.headers?.Authorization !== 'Bearer ' + state.token) {
      return jsonRes({ error: 'unauthorized' }, 401);
    }

    const u = new URL(url);
    const path = u.pathname.slice('/api/v1/'.length);
    const method = init.method || 'GET';

    if (path === 'projects' && method === 'GET') {
      const cursor = u.searchParams.get('cursor');
      if (!cursor) {
        return jsonRes({ results: state.projects.slice(0, 3), next_cursor: 'page2' });
      }
      if (state.repeatCursor) {
        return jsonRes({ results: [], next_cursor: 'page2' });
      }
      return jsonRes({ results: state.projects.slice(3), next_cursor: null });
    }

    if (path === 'projects' && method === 'POST') {
      const body = JSON.parse(init.body);
      const created = {
        id: 'newproj' + (++seq),
        name: body.name,
        is_shared: false,
        is_archived: false,
        is_deleted: false,
        created_at: new Date().toISOString()
      };
      state.projects.push(created);
      return jsonRes(created);
    }

    if (path.startsWith('projects/') && method === 'GET') {
      const pid = path.slice('projects/'.length);
      const proj = state.projects.find(p => p.id === pid);
      if (!proj) return jsonRes({}, 404);
      return jsonRes(proj);
    }

    if (path === 'tasks' && method === 'GET') {
      state.reads++;
      const pid = u.searchParams.get('project_id');
      const cursor = u.searchParams.get('cursor');
      const items = state.open.filter(t => t.project_id === pid);
      if (!cursor) return jsonRes({ results: [], next_cursor: 'next+' });
      return jsonRes({ results: items, next_cursor: state.repeatCursor ? 'next+' : null });
    }

    if (path === 'tasks/completed/by_completion_date' && method === 'GET') {
      state.reads++;
      const pid = u.searchParams.get('project_id');
      const cursor = u.searchParams.get('cursor');
      const items = state.closed.filter(t => t.project_id === pid);
      if (!cursor) return jsonRes({ items: [], next_cursor: 'next+' });
      return jsonRes({ items, next_cursor: state.repeatCursor ? 'next+' : null });
    }

    if (path === 'tasks' && method === 'POST') {
      state.posts++;
      const body = JSON.parse(init.body);
      const created = {
        id: 'new' + state.posts,
        project_id: body.project_id,
        content: body.content,
        description: body.description ?? '',
        priority: body.priority ?? 1,
        due: body.due_datetime ? { datetime: body.due_datetime } : (body.due_date ? { date: body.due_date } : null)
      };
      state.open.push(created);
      return jsonRes(created);
    }

    if(method==='POST' && path.endsWith('/close')) {
      const ix=state.open.findIndex(t=>path==='tasks/'+t.id+'/close');
      if(ix<0) return jsonRes({},404);
      state.posts++;
      state.closed.push(...state.open.splice(ix,1));
      return jsonRes(null,204);
    }
    if (path.startsWith('tasks/')) {
      const tid = path.slice('tasks/'.length);
      const task = state.open.find(t => t.id === tid);
      if (method === 'POST') {
        state.posts++;
        if (!task) return jsonRes({}, 404);
        const body = JSON.parse(init.body);
        if ('description' in body) task.description = body.description;
        if ('priority' in body) task.priority = body.priority;
        if ('due_date' in body) task.due = { date: body.due_date };
        if ('due_datetime' in body) task.due = { datetime: body.due_datetime };
        return jsonRes(task);
      }
      if (method === 'DELETE') {
        state.deletes++;
        if (!task) return jsonRes({}, 404);
        if (!state.deleteSticky) {
          if (state.softDelete) task.is_deleted = true;
          else state.open = state.open.filter(t => t.id !== tid);
        }
        return { ok: true, status: 204, json: async () => null };
      }
      if (method === 'GET') {
        if (!task && !state.wrongReadback) return jsonRes({}, 404);
        return jsonRes(state.wrongReadback ? { id: tid, project_id: 'other', priority: 1, content: 'wrong' } : task);
      }
    }

    return jsonRes({}, 404);
  }

  return { state, fetchImpl };
}

function learnItem(sourceId, title, due = null, submitId = null) {
  return {
    course: '例课',
    title,
    key: 'wl:' + sourceId,
    sourceId,
    ...(submitId ? { submitId } : {}),
    courseId: 'c1',
    due
  };
}

function existingTask(projectId, item, note, id) {
  return {
    id,
    project_id: projectId,
    content: item.course + '｜' + item.title,
    priority: 1,
    description: '同步标识：' + item.key + (note ? '\n' + note : ''),
    due: null
  };
}

test('OJ 独立、学堂合并、全 AC、重复同步及异常保护',async()=>{
  const {state,fetchImpl}=createMockTodoist();
  const at=Date.now(),course='程序设计基础',due='2028-01-01T23:59:00+08:00';
  const wl={...learnItem('10','第十次作业',due),course,ojKey:'oj:20',ojCourseId:'44'};
  const item={course,courseId:'44',sourceId:'21',key:'oj:21',title:'大作业检验',due};
  const ac={...item,title:'作业十',sourceId:'20',key:'oj:20',passed:2,total:2,wlKey:wl.key};
  const oj={at,status:'ok',items:[item],completed:[]};
  const learn={status:'ok',items:[wl]};
  const run=(mode='auto',proof)=>T.runSync(VALID_TOKEN,'p1',{at,results:{oj,learn}},mode,proof,{fetchImpl});
  const old=existingTask('p1',wl,'保留','old');
  state.open.push(old);
  assert.equal((await run()).verified,2);
  assert.match(old.description,/保留\n同步标识：oj:20$/);
  assert.equal(state.open[1].due.datetime,'2028-01-01T15:59:00Z');
  assert.equal(state.open[1].priority,2);
  assert.equal((await run()).same,2);
  learn.items=[];oj.completed=[ac];
  for(const patch of [{cached:true},{at:at-3600001},{status:'partial'}]) {
    Object.assign(oj,patch);
    assert.equal((await run()).close,0);
    Object.assign(oj,{cached:false,at,status:'ok'});
  }
  old.due.is_recurring=true;
  assert.equal((await run()).review,1);
  old.due.is_recurring=false;
  const plan=await run('preview');
  assert.equal(plan.close,1);
  assert.equal(state.closed.length,0);
  state.open.push({...old,id:'dup'});
  await assert.rejects(run('sync',plan.fingerprint),/预览/);
  state.open.pop();
  assert.equal((await run('sync',plan.fingerprint)).verified,1);
  assert.equal(state.closed[0].id,'old');
  assert.equal((await run()).close,0);
  assert.equal(state.posts,3);
  state.closed=[];
  delete ac.wlKey;
  old.description='手动添加';
  state.open.push(old);
  assert.equal((await run()).close,0);
  old.description='同步标识：wl:10';
  assert.equal((await run()).close,1);
});

test('Token 校验、掩码与脱敏错误处理', async () => {
  assert.throws(() => T.validateToken(''), /个人 API Token/);
  assert.throws(() => T.validateToken('short'), /个人 API Token/);
  assert.throws(() => T.validateToken('has space token 12345'), /个人 API Token/);
  assert.equal(T.validateToken('  ' + VALID_TOKEN + '  '), VALID_TOKEN);
  assert.equal(T.maskToken(VALID_TOKEN), '••••cdef');

  const { fetchImpl } = createMockTodoist();
  const wrongToken = 'wrong_secret_token_999999';
  await assert.rejects(
    () => T.listPrivateProjects(wrongToken, { fetchImpl }),
    err => {
      assert.match(err.message, /Token 无效/);
      assert.ok(!err.message.includes(wrongToken), 'must never leak token in error');
      return true;
    }
  );
});

test('拉取私人项目分页过滤与新建私人项目', async () => {
  const { state, fetchImpl } = createMockTodoist();
  const listed = await T.listPrivateProjects(VALID_TOKEN, { fetchImpl });
  assert.deepEqual(listed.projects.map(p => p.id), ['p1', 'p2']);
  assert.equal(listed.defaultProjectId, 'p1');
  assert.equal(listed.tokenHint, '••••cdef');

  const created = await T.createPrivateProject(VALID_TOKEN, '2026秋季作业', { fetchImpl });
  assert.equal(created.name, '2026秋季作业');
  assert.match(created.id, /^newproj\d+$/);

  await assert.rejects(() => T.checkProject(VALID_TOKEN, 'sh1', { fetchImpl }), /私有/);
  await assert.rejects(() => T.checkProject(VALID_TOKEN, 'ar1', { fetchImpl }), /私有/);

  state.repeatCursor = true;
  await assert.rejects(() => T.listPrivateProjects(VALID_TOKEN, { fetchImpl }), /游标重复/);
});

test('直连 Todoist 完整同步：80天分段已完成、去重、任意私人项目、指纹、回读与冲突保护', async () => {
  const { state, fetchImpl } = createMockTodoist();
  const projectId = 'p2'; // 非「课程作业」的自定义私人项目也支持
  const nowMs = Date.now();
  const date = learnItem('w_date', '日期', '2028-01-01', 'xs_date');
  const time = learnItem('w_time', '时刻', '2028-01-01T00:01:00+08:00');
  const unknown = learnItem('w_unknown', '未知');
  const changed = learnItem('w_changed', '调整', '2028-02-01T11:36:00+08:00', 'xs_changed');
  const done = learnItem('w_done', '完成');

  const previous = existingTask(projectId, changed, '截止（北京时间）：2027-12-31 11:36\n同步标识：oj:123\n手写', 'old1');
  previous.content = '自定标题';
  state.open.push(previous);

  const hand = existingTask(projectId, learnItem('w_dup', '同名'), '', 'old2');
  hand.content = ' 例课 | 同名 ';
  hand.description = '';
  state.open.push(hand);

  state.closed.push(existingTask(projectId, done, '同步标识：oj:999', 'done1'));

  const learn = { status: 'ok', items: [date, time, unknown, changed, done, learnItem('w_dup', '同名')] };
  const rain = { status: 'partial', items: [{ key: 'broken' }] };
  const report = { at: nowMs - 5000, results: { learn, rain } };

  const first = await T.runSync(VALID_TOKEN, projectId, report, 'preview', null, { fetchImpl, now: () => nowMs });
  assert.equal(state.posts, 0);
  assert.ok(state.reads >= 4);
  assert.equal(first.projectName, '日常杂项');
  assert.equal(first.create, 3);
  assert.equal(first.update, 1);
  assert.equal(first.completed, 1);
  assert.equal(first.review, 1);
  assert.deepEqual(first.skipped, ['雨课堂']);
  assert.equal(first.rows[0].changes.due_date, '2028-01-01');
  assert.equal(first.rows[1].changes.due_datetime, '2027-12-31T16:01:00Z');
  assert.equal(Object.keys(first.rows[2].changes).length, 4);

  // 过期报告拒绝同步
  await assert.rejects(
    () => T.runSync(VALID_TOKEN, projectId, { ...report, at: nowMs - 3700000 }, 'sync', first.fingerprint, { fetchImpl, now: () => nowMs }),
    /超过一小时/
  );

  // 清单变化后指纹不匹配拒绝同步
  await assert.rejects(
    () => T.runSync(VALID_TOKEN, projectId, { ...report, at: report.at + 1 }, 'sync', first.fingerprint, { fetchImpl, now: () => nowMs }),
    /重新预览/
  );
  assert.equal(state.posts, 0);

  // 正式同步并回读核验
  const synced = await T.runSync(VALID_TOKEN, projectId, report, 'sync', first.fingerprint, { fetchImpl, now: () => nowMs });
  assert.equal(synced.verified, 4);
  assert.equal(state.posts, 4);
  assert.equal(previous.content, '自定标题');
  assert.ok(previous.description.endsWith('11:36\n同步标识：oj:123\n手写'));
  assert.ok(previous.description.includes('2028-02-01'));
  assert.equal(previous.priority, 2);

  // 老任务无偏移本地时刻比对幂等
  previous.due = { date: '2028-02-01T11:36:00' };
  const again = await T.runSync(VALID_TOKEN, projectId, report, 'auto', null, { fetchImpl, now: () => nowMs });
  assert.equal(again.same, 4);
  assert.equal(state.posts, 4);

  // 双平台非 ok 拒绝同步
  learn.status = 'error';
  await assert.rejects(
    () => T.runSync(VALID_TOKEN, projectId, report, 'auto', null, { fetchImpl, now: () => nowMs }),
    /所有平台/
  );

  // 雨课堂同 key 冲突跳过，单条回读不一致报错
  rain.status = 'ok';
  const r1 = { course: '示例', courseId: '2', title: '题', sourceId: 'a', submitId: 'leaf_a', key: 'yk:2:题', due: null };
  const r2 = { course: '示例', courseId: '2', title: '题', sourceId: 'b', key: 'yk:2:题', due: null };
  rain.items = [r1, r2];
  const dupRes = await T.runSync(VALID_TOKEN, projectId, report, 'auto', null, { fetchImpl, now: () => nowMs });
  assert.equal(dupRes.review, 2);
  assert.equal(state.posts, 4);

  rain.items = [r1];
  state.wrongReadback = true;
  await assert.rejects(
    () => T.runSync(VALID_TOKEN, projectId, report, 'auto', null, { fetchImpl, now: () => nowMs }),
    /回读/
  );
  assert.equal(state.posts, 5);
  assert.equal(state.open.at(-1).description, '来源：雨课堂\n截止（北京时间）：未注明\n同步标识：yk:2:题');
  state.wrongReadback = false;
});

test('直连 Todoist 清理模式：仅删唯一匹配非周期开放任务，保护 OJ/周期/重复/已完成任务', async () => {
  const { state, fetchImpl } = createMockTodoist();
  const pid = 'p1';
  const a = learnItem('c_a', '普通一');
  const b = learnItem('c_b', '普通二');
  const c = learnItem('c_c', '带OJ');
  const d = learnItem('c_d', '周期');
  const e = learnItem('c_e', '重复');
  const f = learnItem('c_f', '已完成');

  state.open.push(
    existingTask(pid, a, '', 't1'),
    existingTask(pid, b, '', 't2'),
    existingTask(pid, c, '同步标识：oj:88', 't3'),
    { ...existingTask(pid, d, '', 't4'), due: { date: '2028-03-01', is_recurring: true } },
    existingTask(pid, e, '', 't5'),
    existingTask(pid, e, '', 't6')
  );
  state.closed.push(existingTask(pid, f, '', 't7'));

  const res = await T.runCleanup(VALID_TOKEN, pid, {
    at: Date.now(),
    results: { learn: { status: 'ok', items: [a, c, d, e, f] }, rain: { status: 'ok', items: [] } }
  }, { fetchImpl });

  assert.equal(res.deleted, 1);
  assert.equal(res.verified, 1);
  assert.equal(res.review, 3);
  assert.equal(res.notFound, 1);
  assert.ok(!state.open.some(t => t.id === 't1'));
  assert.ok(state.open.some(t => t.id === 't3'));
  assert.ok(state.open.some(t => t.id === 't4'));
  assert.equal(state.closed.length, 1);

  // 软删除回读成功
  state.softDelete = true;
  const soft = await T.runCleanup(VALID_TOKEN, pid, {
    at: Date.now(),
    results: { learn: { status: 'ok', items: [b] } }
  }, { fetchImpl });
  assert.equal(soft.deleted, 1);
  assert.equal(soft.verified, 1);
  state.softDelete = false;

  // 删除后回读仍存在报错
  const sticky = learnItem('c_sticky', '粘滞');
  state.open.push(existingTask(pid, sticky, '', 't8'));
  state.deleteSticky = true;
  await assert.rejects(
    () => T.runCleanup(VALID_TOKEN, pid, {
      at: Date.now(),
      results: { learn: { status: 'ok', items: [sticky] } }
    }, { fetchImpl }),
    /删除后回读仍存在/
  );
});

test('无 created_at 的旧项目、非法标识拒绝与限流错误容错', async () => {
  assert.throws(() => T.validateItem({ course: '例课', title: '题', courseId: 'c1', sourceId: '../bad', key: 'wl:../bad', due: null }, true), /异常/);
  const { state, fetchImpl } = createMockTodoist({
    projects: [{ id: 'oldp', name: '历史项目', is_shared: false, is_archived: false, is_deleted: false, created_at: null }]
  });
  const res = await T.runSync(VALID_TOKEN, 'oldp', {
    at: Date.now(),
    results: {
      learn: { status: 'ok', items: [learnItem('w_new', '新题')] },
      rain: { status: 'ok', items: [] }
    }
  }, 'preview', null, { fetchImpl });
  assert.equal(res.create, 1);

  state.forceStatus = 429;
  await assert.rejects(() => T.listPrivateProjects(VALID_TOKEN, { fetchImpl }), /过于频繁/);
});
