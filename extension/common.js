'use strict';
// Content scripts share an isolated world, never the page's JavaScript globals.
class ReadError extends Error {}
function check(ok, msg = '接口数据不完整') {
  if (!ok) throw new ReadError(msg);
}
function reason(error) {
  return error instanceof ReadError ? error.message : '未能解析响应';
}
function id(value) {
  check(/^[\w-]+$/.test(String(value ?? '')) && value != null, '缺少有效标识');
  return String(value);
}
function clean(s) {
  check(typeof s === 'string' && s.trim(), '缺少标题或课名');
  return s.trim();
}
function beijing(value) {
  if (!value || value === '0') return null;
  let s = String(value).trim().replace(/^\/Date\((\d+).*$/, '$1');
  if (/^\d{4}-\d\d-\d\d$/.test(s)) return s;
  if (/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(s)) {
    s = s.replace(' ', 'T') + '+08:00';
  }
  const ms = /^\d{10,13}$/.test(s) ? Number(s) * (s.length === 10 ? 1000 : 1) : Date.parse(s);
  check(Number.isFinite(ms), '截止时间格式未知');
  return new Date(ms + 28800000).toISOString().slice(0, 19) + '+08:00';
}
async function request(path, {body, headers = {}} = {}) {
  check(path.startsWith('/') && !path.startsWith('//'));
  let response;
  try {
    response = await fetch(path, {
      method: body ? 'POST' : 'GET', body, credentials: 'same-origin', mode: 'same-origin',
      headers: {Accept:'application/json, text/plain, */*', ...headers},
      cache:'no-store', signal:AbortSignal.timeout(15000)
    });
  } catch {
    throw new ReadError('网络错误或请求超时');
  }
  check(![401,403].includes(response.status), '请重新登录');
  check(response.ok, '请求失败 HTTP ' + response.status);
  let data;
  try { data = await response.json(); }
  catch { throw new ReadError('返回非 JSON，请检查登录状态'); }
  check(data && typeof data === 'object');
  check(![401000,50000,401,403].includes(Number(data.errcode ?? data.code)), '请重新登录');
  const code = [data.errcode,data.error_code,data.code,data.status].find(v=>Number.isInteger(v) && v!==0);
  check(data.success !== false && !Number(data.errcode), '平台返回错误'+(code?' '+code:''));
  return data;
}
async function pool(list, fn, limit = 4) {
  let next = 0;
  const results = [];
  await Promise.all(Array.from({length: Math.min(limit, list.length)}, async () => {
    while (next < list.length) {
      const i = next++;
      try {
        results[i] = {ok:true, ...await fn(list[i])};
      } catch (e) {
        results[i] = {ok:false, error:reason(e)};
      }
    }
  }));
  return results;
}
async function collect(courses, read) {
  check(courses.length > 0, '课程列表为空，请核实学期或账号');
  check(new Set(courses.map(c=>c.id)).size === courses.length, '课程列表重复');
  const results = await pool(courses, read);
  const items = [], excluded = [], issues = [];
  const coverage = courses.map(({id,name}, i) => {
    const row = results[i];
    if (!row.ok) issues.push({courseId:id, course:name, error:row.error});
    items.push(...row.items ?? []);
    excluded.push(...row.excluded ?? []);
    return {id, name, ok:row.ok, method:row.method, fallback:row.fallback, count:row.items?.length ?? null};
  });
  return {status:issues.length ? (issues.length === courses.length ? 'error':'partial') : 'ok',
    coverage, items, excluded, issues};
}
function listen(site, read) {
  chrome.runtime.onMessage.addListener((msg, sender, send) => {
    if (sender.id !== chrome.runtime.id) return;
    if (msg.ping === site) {
      send(site === 'rain' || !!document.querySelector('a[href*="/student/allcourse"]'));
      return;
    }
    if (msg.read !== site) return;
    read().then(send, e=>send({status:'error', issues:[{error:reason(e)}]}));
    return true;
  });
}
