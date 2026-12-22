'use strict';
// This script runs in the isolated world of the normal Tyche tab. The worker
// supplies only a one-use login response, never the stored student credential.
(() => {
  const base='http://166.111.236.164:6080/tyche/';
  if(location.origin+location.pathname!==base) return;
  const decimal=value=>{
    check(/^[1-9]\d*$/.test(String(value)), 'OJ 标识格式异常');
    return String(value);
  };
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  async function api(path,body) {
    const data=await request('/tyche/'+path,{body,headers:{'X-Requested-With':'XMLHttpRequest'}});
    if(data.status==='login' && path!=='user/UserFetchSetting') throw new ReadError('OJ 登录已过期，请重新检查');
    return data;
  }
  const session=()=>api('user/UserFetchSetting');
  async function begin(username) {
    const info=await session();
    if(info.status==='success') return info;
    check(info.status==='login','无法核实 OJ 登录状态');
    if(username) {
      const challenge=await api('user/GetToken?username='+encodeURIComponent(username));
      check(!challenge.vcode,'OJ 要求验证码，请在网站手动登录');
      check(challenge.token!=null && String(challenge.token).length>0 && String(challenge.token).length<=1024,
        'OJ 未返回登录校验信息，请检查学生账号');
      return {challenge:String(challenge.token)};
    }
    // An existing browser login or autofill works without storing a student account.
    for(let i=0;i<12;i++) {
      const form=document.querySelector('#login_form');
      if(form && form.action===base+'user/Login' && form.querySelector('#username')?.value &&
        form.querySelector('#password')?.value && !form.querySelector('#vcode-field')?.offsetHeight) {
        form.querySelector('#login_btn')?.click();
        for(let j=0;j<12;j++) {
          await sleep(600);
          if(document.querySelector('.ui.form.error')) break;
          if(!document.querySelector('#login_form')) return session();
        }
        break;
      }
      await sleep(400);
    }
    throw new ReadError('请在 OJ 设置中填写学生账号，或打开 OJ 登录后重试');
  }
  async function login({username,token,response}) {
    const result=await api('user/Login',new URLSearchParams({username,password:response,token,vcode:''}));
    if(result.status!=='success' && result.returnFailString!=='already_logged_in') {
      throw new ReadError(['username_not_exist','password_mismatch'].includes(result.returnFailString)
        ?'学生账号或密码错误，请修改 OJ 设置':'OJ 登录受限或需要验证，请在网站手动登录');
    }
    return session();
  }
  function deadline(s) {
    if(!s) return null;
    // Tyche treats an unzoned timestamp as UTC, unlike Web Learning.
    return beijing(/[zZ]$|[+-]\d\d:\d\d$/.test(s) || s.length===10 ? s : s+'Z');
  }
  async function readTask(task,gid,course) {
    const tid=decimal(task.tid);
    const detail=await api('task/ShowTask?tid='+tid);
    check(detail.status==='success' && detail.task && String(detail.task.tid)===tid,'无法核实作业详情');
    const row=detail.task;
    check(!row.gid || String(row.gid)===gid,'课程编号不一致');
    const title=clean(row.title);
    check(title===clean(task.title),'作业标题发生变化，请重试');
    check(Array.isArray(row.problems) && row.problems.length,'没有可核实的编程题');
    check(!(Number(row.mode)===2 && /(?:^|,)\s*\d+:/.test(row.description||'')),'包含需人工核对的非编程题');
    const statuses=await api('task/ProblemStatus?tid='+tid);
    check((!statuses.status || statuses.status==='success') && Array.isArray(statuses.statusList),'无法核实评测结果');
    const byId=new Map();
    for(const s of statuses.statusList) {
      const pid=decimal(s.pid);
      check(s.result!=null && /^\d+$/.test(String(s.result)),'评测状态异常');
      byId.set(pid,s);
    }
    const seen=new Set();
    const problems=row.problems.map(p=>{
      const pid=decimal(p.id?.pid);
      check(!seen.has(pid),'题号重复');
      seen.add(pid);
      const s=byId.get(pid);
      return {id:pid,title:clean(p.title),ac:!!s && Number(s.result)===2 &&
        (s.score==null || Number(s.score)===100)};
    });
    check([...byId.keys()].every(pid=>seen.has(pid)),'评测记录与题号不符');
    const passed=problems.filter(p=>p.ac).length;
    const due=deadline(row.endTime||task.endTime);
    const note=due && Date.parse(due)<Date.now() && !/不计入总分|不计入成绩|不计分/.test(title) &&
      /不计入总分|不计入成绩|不计分/.test(row.description||'');
    return {course,courseId:gid,title,sourceId:tid,key:'oj:'+tid,due,passed,problems,
      complete:passed===problems.length,practice:!!note,
      url:base+'#!html/Task.html&gid='+gid+'&tid='+tid};
  }
  async function read(msg) {
    const info=msg.login ? await login(msg.login) : await begin(msg.username);
    if(info.challenge) return info;
    check(info.status==='success' && info.user && !info.user.newUser,'请在 OJ 网站完成学生登录');
    check(!msg.username || !info.user.username || info.user.username===msg.username,
      '当前 OJ 账号与设置不一致，请先在网站切换账号');
    let gid=msg.gid;
    if(!gid) {
      const data=await api('group/GroupList');
      const groups=data.groupList?.filter(g=>g.name?.includes('程序设计基础'));
      check(groups?.length===1,'无法唯一确定程设课程，请在设置中填写课程链接或编号');
      gid=decimal(groups[0].gid);
    }
    const data=await api('group/ShowGroup?gid='+decimal(gid));
    const group=data.group;
    check(group && String(group.gid)===gid && Array.isArray(group.tasks),'未读到课程，请核对 OJ 课程编号与账号');
    const courseName=clean(group.name);
    const course=courseName.includes('程序设计基础')?'程序设计基础':courseName;
    const tasks=group.tasks;
    check(tasks.length>0 && new Set(tasks.map(t=>decimal(t.tid))).size===tasks.length,'OJ 作业列表为空或重复');
    const exams=tasks.filter(t=>/选拔(考试|赛|测试)/.test(t.title));
    const regular=tasks.filter(t=>!exams.includes(t));
    const checked=await pool(regular,t=>readTask(t,gid,course),3);
    const issues=checked.flatMap((x,i)=>x.ok?[]:[{course:regular[i].title,error:x.error}]);
    const rows=checked.filter(x=>x.ok).map(({ok,...x})=>x);
    return {
      status:issues.length?(rows.length?'partial':'error'):'ok',issues,courseName,gid,
      coverage:[{id:gid,name:courseName,ok:!issues.length,count:rows.length}],
      skipped:exams.map(t=>clean(t.title)),
      completed:rows.filter(x=>x.complete),practice:rows.filter(x=>!x.complete && x.practice),
      items:rows.filter(x=>!x.complete && !x.practice)
    };
  }
  chrome.runtime.onMessage.addListener((msg,sender,send)=>{
    if(sender.id!==chrome.runtime.id) return;
    if(msg.ping==='oj') {send(true);return;}
    if(msg.read!=='oj') return;
    read(msg).then(send,e=>send({status:'error',issues:[{error:reason(e)}]}));
    return true;
  });
})();
