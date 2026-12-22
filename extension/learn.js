'use strict';
function csrf(html) {
  for (const pattern of [
    /name=["']_csrf["'][^>]*(?:value|content)=["']([^"']+)/i,
    /(?:value|content)=["']([^"']+)["'][^>]*name=["']_csrf["']/i,
    /[?&]_csrf=([^&"'\s<>]+)/,
    /["']?(?:_csrf|csrfToken)["']?\s*[:=]\s*["']([^"'\s]+)["']/
  ]) {
    const token = pattern.exec(html)?.[1];
    if (token) return decodeURIComponent(token);
  }
  throw new ReadError('学生首页缺少请求校验字段');
}
function decode(s) {
  return String(s ?? '').replace(/&(?:amp|lt|gt|nbsp|quot|#39|#\d+);/g, x =>
    ({'&amp;':'&','&lt;':'<','&gt;':'>','&nbsp;':' ','&quot;':'"','&#39;':"'"})[x]
    ?? String.fromCodePoint(Number(x.slice(2,-1))));
}
function description(row) {
  if (!row.nr) return '';
  let s = String(row.nr);
  try { s = new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(s), c=>c.charCodeAt(0))); }
  catch { /* Some lists already contain plain text. */ }
  return decode(s.replace(/<(br|\/p|\/div)\b[^>]*>/gi,'\n').replace(/<[^>]*>/g,'')).trim();
}
async function learnCourse(course, api) {
  const items = [], excluded = [], seen = new Set();
  const method = 'zyListWj';
  let expected = course.pending;
  if (expected === 0) return {items,excluded,method:'课程统计'};
  for (let page=0; page<100; page++) {
    const params = {wlkcid:course.id, iDisplayStart:seen.size, iDisplayLength:50};
    const body = new URLSearchParams({aoData: JSON.stringify(
      Object.entries(params).map(([name,value])=>({name,value})))});
    const data = await api('/b/wlxt/kczy/zy/student/zyListWj', body);
    const obj = data.object ?? data.resultList;
    const rows = Array.isArray(obj) ? obj : obj?.aaData ?? obj?.resultsList;
    check(Array.isArray(rows), '未提交作业列表格式异常');
    const total = obj.iTotalDisplayRecords ?? obj.iTotalRecords ?? data.iTotalRecords ?? obj.totalCount;
    if (total != null) {
      check(expected == null || expected === Number(total), '未提交统计与列表不一致');
      expected = Number(total);
    }
    for (const row of rows) {
      const sourceId = id(row.zyid ?? row.xszyid);
      check(!seen.has(sourceId), '作业分页重复');
      seen.add(sourceId);
      const title = clean(decode(row.bt));
      const due = beijing(row.jzsj || row.jzsjStr);
      const submitId = row.xszyid != null && /^[\w-]+$/.test(String(row.xszyid)) ? String(row.xszyid) : null;
      const url = submitId
        ? 'https://learn.tsinghua.edu.cn/f/wlxt/kczy/zy/student/tijiao?wlkcid='+encodeURIComponent(course.id)+'&xszyid='+encodeURIComponent(submitId)
        : 'https://learn.tsinghua.edu.cn/f/wlxt/kczy/zy/student/beforePageList?wlkcid='+encodeURIComponent(course.id);
      const item = {key:'wl:'+sourceId, sourceId, ...(submitId?{submitId}:{}), courseId:course.id, course:course.name,
        title, due, description:description(row), url};
      items.push(item);
    }
    if (expected != null ? seen.size === expected : rows.length < 50) return {items,excluded,method};
    check(rows.length && (expected == null || seen.size < expected), '未提交作业数量不符');
  }
  throw new ReadError('分页超限');
}
async function learn() {
  const token = csrf(document.documentElement.outerHTML);
  const api = (path,body)=>request(path+'?_csrf='+encodeURIComponent(token),
    {body, headers:{'X-Requested-With':'XMLHttpRequest'}});
  const {result} = await api('/b/kc/zhjw_v_code_xnxq/getCurrentAndNextSemester');
  const semester = id(result?.id ?? result?.xnxq ?? (typeof result==='string' ? result : null));
  const {resultList} = await api('/b/wlxt/kc/v_wlkc_xs_xkb_kcb_extend/student/loadCourseBySemesterId/'+semester+'/zh');
  check(Array.isArray(resultList), '未获取到课程列表');
  const courses = resultList.map(c=>({
    id:id(c.wlkcid), name:clean(decode(c.kcm || c.zywkcm)),
    pending:/^\d+$/.test(String(c.wjzys)) ? Number(c.wjzys) : null
  }));
  return {semester, ...await collect(courses, c=>learnCourse(c,api))};
}
listen('learn', learn);
