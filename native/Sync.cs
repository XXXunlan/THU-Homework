using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Fields = System.Collections.Generic.Dictionary<string,object>;

class Report {
    public long at;
    public Dictionary<string,Source> results;
    public class Source {
        public string status;
        public Item[] items, completed;
        public string[] eligible;
        public Item[] verified;
        public long at;
        public bool cached;
        public bool Fresh() {
            var age=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-at;
            return !cached && status=="ok" && items!=null && age>=-60000 && age<=3600000;
        }
        public IEnumerable<Item> CompletedItems() {
            foreach(var item in completed??new Item[0]) {
                if(item.problems!=null) {
                    // The JSON export contains individual results. The worker compacts these before messaging.
                    if(eligible==null || !eligible.Contains(item.key) || !item.complete || item.practice ||
                       item.problems.Any(p=>!p.ac || String.IsNullOrEmpty(p.id)) ||
                       item.problems.Select(p=>p.id).Distinct().Count()!=item.problems.Length) continue;
                    var links=(verified??new Item[0]).Where(w=>w.ojKey==item.key).ToList();
                    if(links.Count>1) continue;
                    item.wlKey=links.Count==1?links[0].key:null;
                    item.total=item.problems.Length;
                }
                if(item.total>0 && item.total==item.passed) yield return item;
            }
        }
    }
}
class Item {
    public string course, title, courseId, sourceId, submitId, key, due;
    public string ojKey, ojCourseId, wlKey;
    public int passed, total;
    public bool complete, practice;
    public Problem[] problems;
    public class Problem {public string id; public bool ac;}
    public string[] Keys {get {return new[]{key,ojKey,wlKey}.Where(k=>k!=null).ToArray();}}
    public string Name {get {return course+"｜"+title;}}
    public string Deadline {get {return due==null ? "未注明" : due.Substring(0,Math.Min(16,due.Length)).Replace('T',' ');}}
    public void Validate(bool learn) {Validate(learn?"learn":"rain");}
    public void Validate(string site,bool closing=false) {
        var expected=site=="oj"?"oj:"+sourceId:site=="learn" ? "wl:"+sourceId : "yk:"+courseId+":"+title;
        if((site=="oj" && !Regex.IsMatch(courseId+":"+sourceId,@"\A[1-9][0-9]*:[1-9][0-9]*\z")) ||
           (ojKey!=null && (site!="learn" || course!="程序设计基础" ||
             !Regex.IsMatch(ojCourseId+":"+ojKey,@"\A[1-9][0-9]*:oj:[1-9][0-9]*\z"))) ||
           (wlKey!=null && (!closing || course!="程序设计基础" || !Regex.IsMatch(wlKey,@"\Awl:[\w-]+\z"))))
            throw new SyncError("OJ 来源标识异常");
        if (key!=expected || !Regex.IsMatch(courseId??"", @"\A[\w-]+\z") ||
            !Regex.IsMatch(sourceId??"", @"\A[\w-]+\z") ||
            (!String.IsNullOrEmpty(submitId) && !Regex.IsMatch(submitId, @"\A[\w-]+\z")) ||
            new[]{course,title}.Any(s=>String.IsNullOrWhiteSpace(s) || s.Any(Char.IsControl)) || Name.Length>500)
            throw new SyncError("作业名称或来源标识异常，请重新抓取");
        DateTime date;
        if(due!=null && !DateTime.TryParseExact(due,new[]{"yyyy-MM-dd","yyyy-MM-ddTHH:mm:ss'+08:00'"},
                CultureInfo.InvariantCulture,DateTimeStyles.None,out date))
            throw new SyncError("作业截止格式异常");
    }
}

class Row {
    public string name, action, deadline;
    public Fields changes;
    public string id;
}
class Result {
    public string mode, fingerprint;
    public int create, update, close, same, completed, review, verified, deleted, notFound;
    public List<string> skipped = new List<string>();
    public List<Row> rows = new List<Row>();
}

static class Sync {
    const int P3=2;
    const string DateLabel="截止（北京时间）：";
    static readonly Regex DateLine = new Regex(@"(?m)^截止（北京时间）：(?:\d{4}-\d\d-\d\d(?: \d\d:\d\d)?|未注明)(?=\r?$)");
    static string Normal(string name) {
        return Regex.Replace(name.Normalize(NormalizationForm.FormKC),@"\s+","").ToUpperInvariant();
    }
    static bool Marked(RemoteTask task, string key) {
        return (task.description??"").Split('\n').Any(line=>line.Trim()=="同步标识："+key);
    }
    static bool HasOtherSyncMarker(RemoteTask task, string key) {
        var expected="同步标识："+key;
        foreach(var raw in (task.description??"").Split('\n')) {
            var line=raw.Trim();
            if(line.StartsWith("同步标识：") && line!=expected) return true;
        }
        return false;
    }
    static string Deadline(RemoteTask task) {
        if(task.due==null) return null;
        var value=task.due.datetime??task.due.date;
        if (value==null) throw new SyncError("Todoist 截止字段缺失");
        if (value.Length==10) return value;
        // Old Todoist tasks use local wall time without an offset.
        if(!Regex.IsMatch(value,@"(Z|[+-]\d\d:\d\d)$")) {
            if(!String.IsNullOrEmpty(task.due.timezone) && task.due.timezone!="Asia/Shanghai"
                && task.due.timezone!="Asia/Chongqing") throw new SyncError("遇到非北京时间的浮动截止，请核对");
            value+="+08:00";
        }
        return DateTimeOffset.Parse(value,CultureInfo.InvariantCulture).ToOffset(TimeSpan.FromHours(8))
            .ToString("yyyy-MM-dd HH:mm");
    }
    static void SetDue(Fields patch,Item item) {
        if(item.due==null) return;
        if(item.due.Length==10) patch["due_date"]=item.due;
        else patch["due_datetime"]=DateTimeOffset.Parse(item.due,CultureInfo.InvariantCulture)
            .UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ssZ");
    }
    static string Identity(string name) {
        return Regex.Replace(Normal(name),@"^程序设计基础\|第(.+)次作业$","程序设计基础|作业$1");
    }
    static bool Matches(RemoteTask t,Item item) {
        if(item.Keys.Any(k=>Marked(t,k))) return true;
        // Legacy Learn tasks can disappear from the pending list before their first OJ sync.
        if(!item.key.StartsWith("oj:") || item.wlKey!=null || item.course!="程序设计基础" ||
           item.due==null || Identity(t.content)!=Identity(item.Name) || Deadline(t)!=item.Deadline) return false;
        var markers=(t.description??"").Split('\n').Select(s=>s.Trim()).Where(s=>s.StartsWith("同步标识：")).ToArray();
        return markers.Length==1 && Regex.IsMatch(markers[0],@"\A同步标识：wl:[\w-]+\z");
    }
    static bool Conflict(RemoteTask t,Item item) {
        if(!item.key.StartsWith("oj:") && item.ojKey==null) return false;
        var lines=(t.description??"").Split('\n').Select(s=>s.Trim()).Where(s=>s.StartsWith("同步标识：")).ToArray();
        return lines.Count(s=>s.StartsWith("同步标识：wl:"))>1 ||
            lines.Any(s=>!item.Keys.Any(k=>s=="同步标识："+k) &&
              !(item.wlKey==null && item.key.StartsWith("oj:") && Regex.IsMatch(s,@"\A同步标识：wl:[\w-]+\z")));
    }
    static void Plan(Result plan, ITasks api, Item item, bool collision,bool closing,
                     List<RemoteTask> active,List<RemoteTask> done) {
        var open=active.Where(x=>Matches(x,item)).ToList();
        if(closing && open.Count==0) return;
        var row=new Row{name=item.Name,deadline=item.Deadline,action="review"};
        plan.rows.Add(row);
        var closed=done.Any(x=>Matches(x,item));
        if(collision || open.Count>1 || (closed && open.Count>0)) {plan.review++;return;}
        if(closed) {row.action="completed";plan.completed++;return;}
        var patch=new Fields();
        if(open.Count==0) {
            // A name match can prevent a duplicate, but cannot authorize an edit.
            var name=Identity(item.Name);
            if(active.Concat(done).Any(t=>Identity(t.content)==name)) {plan.review++;return;}
            patch["content"]=item.Name;
            patch["project_id"]=api.Project;
            patch["priority"]=P3;
            patch["description"]="来源："+(item.key.StartsWith("oj:")?"Tyche OJ":item.key.StartsWith("wl:")?"网络学堂":"雨课堂")+
                "\n"+DateLabel+item.Deadline+String.Concat(item.Keys.Select(k=>"\n同步标识："+k));
            SetDue(patch,item);
            plan.create++;
            row.action="create";
        } else {
            var task=open[0];
            if((task.due!=null && task.due.is_recurring) || Conflict(task,item)) {plan.review++;return;}
            row.id=task.id;
            if(closing) {row.action="close";plan.close++;return;}
            if(task.priority!=P3) patch["priority"]=P3;
            var desc=task.description;
            if(item.due!=null) {
                if(Deadline(task)!=item.Deadline) SetDue(patch,item);
                desc=DateLine.Replace(desc,DateLabel+item.Deadline,1);
            }
            foreach(var key in item.Keys) if(!Marked(task,key)) desc+="\n同步标识："+key;
            if(desc!=task.description) patch["description"]=desc;
            if(patch.Count==0) {row.action="same";plan.same++;return;}
            row.action="update";
            plan.update++;
        }
        row.changes=patch;
    }

    static bool Verified(RemoteTask task,Row row,string project) {
        var fields=row.changes;
        return task.project_id==project && task.priority==P3 &&
            (!fields.ContainsKey("content") || task.content==(string)fields["content"]) &&
            (!fields.ContainsKey("description") || task.description==(string)fields["description"]) &&
            (row.deadline=="未注明" || Deadline(task)==row.deadline);
    }
    public static Result Run(ITasks api,Report report,string mode,string proof) {
        var plan=new Result{mode=mode};
        var items=new List<Item>();
        var closing=new HashSet<Item>();
        Report.Source oj;
        bool fresh=report.results.TryGetValue("oj",out oj) && oj!=null && oj.Fresh();
        bool any=false;
        foreach(string site in new[]{"learn","rain","oj"}) {
            if(site=="oj" && oj==null) continue;
            Report.Source source;
            if(!report.results.TryGetValue(site,out source) || source==null || source.status!="ok" || source.items==null || (site=="oj" && !fresh)) {
                plan.skipped.Add(site=="oj"?"OJ":site=="learn"?"网络学堂":"雨课堂");
                continue;
            }
            any=true;
            foreach(var item in source.items) {
                if(item.ojKey!=null && !fresh) continue;
                item.Validate(site);
                items.Add(item);
            }
        }
        if(!any) throw new SyncError("所有平台都未完整读取，未同步");
        if(fresh) foreach(var item in oj.CompletedItems()) {
            item.Validate("oj",true);
            closing.Add(item);
            items.Add(item);
        }
        var active=api.List(false);
        var done=api.List(true);
        var taskToKey=new Dictionary<string,string>();
        var rowKey=new Dictionary<Row,string>();
        foreach(var x in items) {
            bool collision=items.Any(y=>y!=x && (y.Keys.Intersect(x.Keys).Any() || Identity(x.Name)==Identity(y.Name)));
            int before=plan.rows.Count;
            Plan(plan,api,x,collision,closing.Contains(x),active,done);
            if(plan.rows.Count>before) {
                var added=plan.rows[before];
                rowKey[added]=x.ojKey??x.key;
                if(!String.IsNullOrEmpty(added.id)) taskToKey[added.id]=rowKey[added];
            }
        }
        foreach(var row in plan.rows.Where(r=>r.action=="update" || r.action=="close").ToArray()) {
            if(plan.rows.Count(r=>r.id==row.id)>1) {
                if(row.action=="close") plan.close--;else plan.update--;
                row.action="review";row.changes=null;plan.review++;
                if(!String.IsNullOrEmpty(row.id)) taskToKey.Remove(row.id);
            }
        }
        var data=new JavaScriptSerializer().Serialize(new{report.at,api.Project,plan.skipped,plan.rows});
        using(var sha=SHA256.Create()) plan.fingerprint=Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(data)));
        if(mode=="preview") {
            LinkIndex.TryUpdate(report,taskToKey);
            return plan;
        }
        if(mode!="auto" && (mode!="sync" || proof!=plan.fingerprint))
            throw new SyncError("同步清单已变化，请重新预览");
        foreach(var row in plan.rows.Where(r=>r.changes!=null || r.action=="close")) {
            try {
                if(row.action=="close") {
                    api.Close(active.Single(x=>x.id==row.id));
                    plan.verified++;
                    continue;
                }
                var task=api.Write(row.id,row.changes);
                if(!Verified(task,row,api.Project)) throw new SyncError("写入后回读不一致");
                string k;
                if(rowKey.TryGetValue(row,out k)) taskToKey[task.id]=k;
                plan.verified++;
            } catch (Exception e) {
                LinkIndex.TryUpdate(report,taskToKey);
                throw new SyncError("已核验 "+plan.verified+" 项。"+(e is SyncError?e.Message:"写入或回读中断")+
                                    "，请先重新预览确认结果");
            }
        }
        LinkIndex.TryUpdate(report,taskToKey);
        return plan;
    }
    public static Result Cleanup(ITasks api,Report report) {
        var plan=new Result{mode="cleanup"};
        var items=new List<Item>();
        var seenKeys=new HashSet<string>();
        if(report==null || report.results==null) throw new SyncError("缺少待清理作业清单");
        foreach(string site in new[]{"learn","rain"}) {
            Report.Source source;
            if(!report.results.TryGetValue(site,out source) || source==null || source.items==null) continue;
            foreach(var item in source.items) {
                item.Validate(site=="learn");
                if(seenKeys.Add(item.key)) items.Add(item);
            }
        }
        if(items.Count==0) return plan;
        var active=api.List(false);
        var rowKey=new Dictionary<Row,string>();
        foreach(var item in items) {
            var row=new Row{name=item.Name,deadline=item.Deadline,action="notFound"};
            plan.rows.Add(row);
            rowKey[row]=item.key;
            var open=active.Where(x=>Marked(x,item.key)).ToList();
            if(open.Count==0) {plan.notFound++;continue;}
            if(open.Count>1) {row.action="review";plan.review++;continue;}
            var task=open[0];
            row.id=task.id;
            if((task.due!=null && task.due.is_recurring) || HasOtherSyncMarker(task,item.key)) {
                row.action="review";plan.review++;continue;
            }
            row.action="delete";
        }
        foreach(var row in plan.rows.Where(r=>r.action=="delete").ToArray()) {
            if(plan.rows.Count(r=>r.id==row.id)>1) {
                row.action="review";plan.review++;
            }
        }
        var deletedIds=new List<string>();
        var deletedKeys=new List<string>();
        foreach(var row in plan.rows.Where(r=>r.action=="delete")) {
            try {
                api.Delete(row.id);
                deletedIds.Add(row.id);
                string k;
                if(rowKey.TryGetValue(row,out k)) deletedKeys.Add(k);
                plan.deleted++;
                plan.verified++;
            } catch(Exception e) {
                LinkIndex.TryRemove(deletedIds,deletedKeys);
                throw new SyncError("已清理 "+plan.verified+" 项。"+
                    (e is SyncError?e.Message:"删除或回读中断")+"，请检查 Todoist 后重试");
            }
        }
        LinkIndex.TryRemove(deletedIds,deletedKeys);
        return plan;
    }
}
