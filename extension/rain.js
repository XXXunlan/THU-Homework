'use strict';
function rainItem(course, row) {
  const title = clean(row.name || row.title);
  const rawLeaf = [row.leaf_id, row.leafId].find(v=>v!=null && /^[\w-]+$/.test(String(v)));
  const submitId = rawLeaf != null ? String(rawLeaf) : null;
  const sourceId = id(submitId ?? row.id ?? row.activity_id);
  const url = submitId
    ? 'https://pro.yuketang.cn/ai-workspace/lms-graph/'+encodeURIComponent(course.id)+'/exercise/'+encodeURIComponent(submitId)+'?is_chapter=1'
    : 'https://pro.yuketang.cn/v2/web/studentLog/'+encodeURIComponent(course.id);
  return {key:'yk:'+course.id+':'+title, sourceId, ...(submitId?{submitId}:{}), course:course.name, courseId:course.id, title,
    due:beijing(row.deadline || row.score_deadline || row.score_deadline_ts || row.end_time),
    url};
}
async function todos(course, sku, get) {
  const items = new Map();
  const path = '/c27/online_courseware/course/classroom/'+course.id+'/'+id(sku)+'/todo_list/?client_type=web';
  let count = 0;
  const pages = new Set();
  for(let page=1;page<=100;page++) {
    const data = await get(path + (page===1?'':'&page='+page));
    const d = data?.data ?? data;
    const rows = d?.result ?? d?.results ?? d?.list ?? d?.items;
    check(Array.isArray(rows), '待办列表格式异常');
    const fingerprint = JSON.stringify(rows.map(r=>[r.type,r.leaf_id,r.id,r.name]));
    check(!pages.has(fingerprint), '待办分页重复');
    pages.add(fingerprint);
    count += rows.length;
    for (const row of rows) {
      const type = row.type ?? row.leaf_type ?? row.activity_type;
      check(type != null, '待办缺少类别');
      if (Number(type) !== 6) continue;
      const item = rainItem(course,row);
      items.set(item.sourceId,item);
    }
    const more = d.has_more || d.next || Number(d.total ?? d.count)>count;
    if (!more) return {items:[...items.values()], method:'todo_list'};
    check(rows.length, '待办缺页');
  }
  throw new ReadError('待办分页超限');
}
function isSubmitted(detail) {
  const ps = detail?.problems;
  check(Array.isArray(ps) && ps.length, '作业提交状态不可读');
  const answered = x => [3,4].includes(Number(x?.status)) || Number(x?.submit_time)>0 ||
    !!(x?.my_answer?.content?.trim?.() || x?.my_answer?.attachment?.length || x?.my_answer?.pics?.length);
  const done = ps.filter(p=>answered(p.user) || answered(p)).length;
  check(done || detail.answer_count != null || ps.every(p=>p.user?.status!=null), '缺少作答状态');
  return done === ps.length || (done===0 && Number(detail.answer_count)>=ps.length);
}
async function logs(course, get) {
  const items = [], seen = new Set();
  for(let page=0;page<100;page++) {
    const d = await get('/v2/api/web/logs/learn/'+course.id+'?page='+page+'&offset=200&sort=0&actype=-1');
    check(Array.isArray(d?.activities), '学习日志格式异常');
    const before = seen.size;
    for (const a of d.activities) {
      check(a.type != null, '学习日志缺少类别');
      const key = a.type+':'+(a.id ?? a.courseware_id ?? JSON.stringify(a));
      if(seen.has(key)) continue;
      seen.add(key);
      if(Number(a.type)!==19) continue;
      const content = a.content;
      const path = '/mooc-api/v1/lms/exercise/get_exercise_list/'+id(content?.leaf_type_id)+
        '/?classroom_id='+course.id+'&term=latest&uv_id='+course.uv;
      if (!isSubmitted(await get(path))) items.push(rainItem(course,
        {title:a.title, leaf_id:content.leaf_id, id:content.leaf_id ?? a.id ?? a.courseware_id, deadline:content.score_d}));
    }
    check(!d.activities.length || seen.size>before,'学习日志分页重复');
    if (!(d.has_more ?? (d.activities.length===200))) return {items, method:'学习日志'};
    check(d.activities.length, '学习日志缺页');
  }
  throw new ReadError('学习日志分页超限');
}
async function rain() {
  const get = async (path,uv=0,cid)=>{
    const json = await request(path, {headers:{'XTBZ':'ykt','Xt-Agent':'web',
      'uv-id':String(uv),'university-id':String(uv),...(cid?{'classroom-id':cid}:{})}});
    check(json.success === true || json.errcode === 0 || json.code === 0, '雨课堂未返回成功标记');
    check(json.data && typeof json.data === 'object','雨课堂缺少数据');
    return json.data;
  };
  const data = await get('/v2/api/web/courses/list?identity=2');
  check(Array.isArray(data.list), '班级列表格式异常');
  const courses = data.list.filter(c=>![true,1,'1'].includes(c.is_archive)
    && ![true,1,'1'].includes(c.is_archived)).map(c=>({
      id:id(c.classroom_id), name:clean(c.course?.name || c.name),
      uv:id(c.course?.university_id ?? c.university_id ?? c.uv_id ?? 0),
      platform:c.course?.platform || c.platform_id, role:c.role, sku:c.sku_id || c.free_sku_id
    }));
  return collect(courses, async c=>{
    const read = path=>{
      const url = new URL(path,location.origin);
      if (c.uv !== '0') {
        url.searchParams.set('uv_id',c.uv);
        url.searchParams.set('platform_id',c.platform || 3);
      }
      return get(url.pathname+url.search, c.uv,c.id);
    };
    let stage = '班级信息';
    try {
      const info = await read('/v2/api/web/classrooms/'+c.id+'?role=5');
      check(info.classroom_id != null || info.course_id != null || info.user_role != null, '班级信息不完整');
      c.sku = info.sku_id || info.free_sku_id || c.sku;
      if (c.uv==='0') c.uv = id(info.university_id || info.uv_id || c.uv);
      c.role = info.user_role ?? c.role;
      if (c.sku && c.uv!=='0' && Number(c.role)!==6) {
        stage = '全部待办';
        return await todos(c,c.sku,read);
      }
    } catch (error) {
      if (reason(error).includes('重新登录')) throw error;
      // The log API also serves classrooms that do not expose the todo widget.
      const fallback = stage+' · '+reason(error);
      try {
        return {...await logs(c,read),fallback};
      } catch (second) {
        throw new ReadError(fallback+'，学习日志 · '+reason(second));
      }
    }
    return logs(c,read);
  });
}
listen('rain',rain);
