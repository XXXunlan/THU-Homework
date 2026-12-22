'use strict';
globalThis.Tyche = (() => {
  const loginUrl='http://166.111.236.164:6080/tyche/#!html/Login.html';
  const isSaturday=ms=>new Date(ms+28800000).getUTCDay()===6;
  let access;
  async function settings() {
    await (access ??= chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'}));
    const {tycheConfig}=await chrome.storage.local.get('tycheConfig');
    if(tycheConfig) return tycheConfig;
    // Compatibility for local 0.4.1 installations only. Settings override the file.
    try {
      const r=await fetch(chrome.runtime.getURL('tyche.local.json'),{cache:'no-store',redirect:'error'});
      if(r.ok) {
        const old=await r.json();
        if(old.username==='cs' && typeof old.password==='string')
          return {outer:old.password,weekly:true,gid:old.gid||''};
      }
    } catch { /* Most installations don't have a local file. */ }
    return {weekly:false,gid:''};
  }
  async function status() {
    const cfg=await settings();
    return {hasOuter:!!cfg.outer,hasStudent:!!cfg.student,weekly:!!cfg.weekly,gid:cfg.gid};
  }
  // Reproduce the normal Tyche client protocol with the browser's Web Crypto.
  // The student password and its reusable digest must never reach the HTTP tab.
  async function digest(value) {
    const bytes=await crypto.subtle.digest('SHA-1',new TextEncoder().encode(value));
    return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
  }
  function groupId(value) {
    const input=String(value||'').trim();
    if(!input || /^[1-9]\d*$/.test(input)) return input;
    const match=/^http:\/\/166\.111\.236\.164:6080\/tyche\/#!html\/(?:Group|Task)\.html&gid=([1-9]\d*)(?:&tid=\d+)?$/.exec(input);
    if(!match) throw Error('请填写 OJ 课程编号或完整课程链接');
    return match[1];
  }
  async function configure(msg) {
    const old=await settings();
    const config={gid:groupId(msg.gid),weekly:!!msg.weekly,
      outer:msg.clearOuter?'':(msg.outer||old.outer||'')};
    if(msg.username || msg.password) {
      if(!msg.username?.trim() || !msg.password) throw Error('更换学生账号时，请同时填写账号和密码');
      config.student={username:msg.username.trim(),digest:await digest(msg.password)};
    } else if(old.student && !msg.clearStudent) config.student=old.student;
    if(config.weekly && !config.outer) throw Error('开启周六检查前请填写外层密码');
    await chrome.storage.local.set({tycheConfig:config});
    return old.gid!==config.gid || old.student?.username!==config.student?.username;
  }
  async function read(tabId) {
    const {student,gid}=await settings();
    const send=extra=>chrome.tabs.sendMessage(tabId,{read:'oj',gid,username:student?.username,...extra});
    const start=await send({});
    if(!start?.challenge || !student) return start;
    const token=start.challenge;
    return send({login:{username:student.username,token,response:await digest(student.digest+token)}});
  }
  function normal(s) {
    return s.normalize('NFKC').replace(/\s+/g,'').replace(/^第(.+)次作业$/,'作业$1');
  }
  function matches(a,b) {
    return a.course==='程序设计基础' && b.course===a.course && normal(a.title)===normal(b.title) &&
      (!a.due || !b.due || a.due.slice(0,10)===b.due.slice(0,10));
  }
  function reconcile(raw,rules) {
    const source=raw.results.oj;
    if(!source) return ExclusionRules.applyRulesToReport(raw,rules);
    const input=raw.results.learn?.items??[];
    const complete=source.status==='ok'?source.completed??[]:[];
    const pending=source.items??[];
    const all=source.status==='ok'?[...complete,...pending]:[];
    const merged=new Set();
    const verified=[];
    const learn=[];
    for(const item of input) {
      const found=all.filter(x=>matches(item,x));
      if(found.length!==1 || input.filter(x=>matches(x,found[0])).length!==1) {
        learn.push(item);
        continue;
      }
      const oj=found[0];
      if(oj.complete) verified.push({...item,ojKey:oj.key});
      else if(ExclusionRules.findMatchingRule(oj,'oj',rules)) continue;
      else {
        merged.add(oj.key);
        learn.push({...item,due:oj.due||item.due,ojKey:oj.key,ojCourseId:oj.courseId,
          ojUrl:oj.url,passed:oj.passed,problems:oj.problems});
      }
    }
    const eligible=complete.filter(oj=>{
      const wl=verified.find(item=>item.ojKey===oj.key);
      return !oj.practice && !ExclusionRules.findMatchingRule(oj,'oj',rules) &&
        !(wl && ExclusionRules.findMatchingRule(wl,'learn',rules));
    }).map(oj=>oj.key);
    const results={...raw.results,oj:{...source,items:pending.filter(x=>!merged.has(x.key)),verified,eligible}};
    if(results.learn) results.learn={...results.learn,items:learn};
    return ExclusionRules.applyRulesToReport({...raw,results},rules);
  }
  return {loginUrl,settings,status,configure,read,reconcile,isSaturday};
})();
