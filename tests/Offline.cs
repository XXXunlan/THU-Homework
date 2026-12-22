using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Fields = System.Collections.Generic.Dictionary<string,object>;

class Offline : HttpMessageHandler {
    static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
    static void Check(bool ok,string msg) {if(!ok) throw new Exception(msg);}
    static void Reject(Action action, string fragment) {
        try { action(); } catch(SyncError e) {Check(e.Message.Contains(fragment),e.Message);return;}
        throw new Exception("Expected rejection: "+fragment);
    }
    public int posts,reads,deletes;
    public bool repeat,shared,wrong,deleteSticky,softDelete;
    public List<RemoteTask> open=new List<RemoteTask>();
    public List<RemoteTask> closed=new List<RemoteTask>();

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken cancel) {
        var path=request.RequestUri.AbsolutePath.Substring("/api/v1/".Length);
        var query=request.RequestUri.Query;
        Check(request.RequestUri.Host=="todoist.invalid","test host");
        object result;
        var task=open.FirstOrDefault(t=>path=="tasks/"+t.id);
        if(request.Method==HttpMethod.Delete) {
            deletes++;
            if(task==null) return new HttpResponseMessage(System.Net.HttpStatusCode.NotFound);
            if(!deleteSticky) {
                if(softDelete) task.is_deleted=true;
                else open.Remove(task);
            }
            return new HttpResponseMessage(System.Net.HttpStatusCode.NoContent);
        }
        if(request.Method==HttpMethod.Post) {
            posts++;
            if(path.EndsWith("/close")) {
                task=open.Single(t=>path=="tasks/"+t.id+"/close");
                open.Remove(task);
                closed.Add(task);
                return new HttpResponseMessage(System.Net.HttpStatusCode.NoContent);
            }
            var body=Json.Deserialize<Fields>(await request.Content.ReadAsStringAsync());
            if(path=="tasks") {
                task=new RemoteTask{id="new"+posts,project_id=(string)body["project_id"],content=(string)body["content"]};
                open.Add(task);
            }
            if(body.ContainsKey("description")) task.description=(string)body["description"];
            if(body.ContainsKey("priority")) task.priority=(int)body["priority"];
            foreach(var field in new[]{"due_date","due_datetime"})
                if(body.ContainsKey(field)) task.due=new RemoteTask.Due{date=(string)body[field]};
            result=task;
        } else if(path=="projects/demo") {
            result=new {id="demo",name="课程作业",is_shared=shared,created_at=DateTime.UtcNow.AddDays(-90).ToString("o")};
        } else if(path=="tasks" || path=="tasks/completed/by_completion_date") {
            Check(query.Contains("project_id=demo"),"scope");
            reads++;
            var second=query.Contains("cursor=next%2B");
            string cursor=second&&!repeat?null:"next+";
            if(path=="tasks") result=new {results=second?open.ToArray():new RemoteTask[0],next_cursor=cursor};
            else result=new {items=second?closed.ToArray():new RemoteTask[0],next_cursor=cursor};
        } else if(task==null && !wrong) {
            return new HttpResponseMessage(System.Net.HttpStatusCode.NotFound);
        } else result=wrong?new RemoteTask():task;
        return new HttpResponseMessage{Content=new StringContent(Json.Serialize(result))};
    }

    static Item Learn(string title,string due=null,string submitId=null) {
        return new Item{course="例课",title=title,key="wl:"+title,sourceId=title,submitId=submitId,courseId="c",due=due};
    }
    static int counter;
    static RemoteTask Existing(Item item,string note) {
        return new RemoteTask{id="old"+(++counter),project_id="demo",content=item.Name,priority=1,
            description="同步标识："+item.key+"\n"+note};
    }
    static int Main() {
        try {Run();return 0;}
        catch(Exception e) {Console.Error.WriteLine(e.Message);return 1;}
    }
    static void Run() {
        var tempIndex=Path.Combine(Path.GetTempPath(),"thu-hw-links-"+Guid.NewGuid().ToString("N")+".dat");
        LinkIndex.PathOverride=tempIndex;
        try { RunCore(tempIndex); }
        finally { try { if(File.Exists(tempIndex)) File.Delete(tempIndex); } catch {} }
    }
    static void RunCore(string tempIndex) {
        var fixture=new Offline();
        var date=Learn("日期","2028-01-01","xs_date");
        var time=Learn("时刻","2028-01-01T00:01:00+08:00");
        var unknown=Learn("未知");
        var changed=Learn("调整","2028-02-01T11:36:00+08:00","xs_changed");
        var done=Learn("完成");
        var previous=Existing(changed,"截止（北京时间）：2027-12-31 11:36\n同步标识：oj:123\n手写");
        previous.content="自定标题";
        fixture.open.Add(previous);
        var hand=Existing(Learn("同名"),"");
        hand.content=" 例课 | 同名 ";
        hand.description="";
        fixture.open.Add(hand);
        fixture.closed.Add(Existing(done,"同步标识：oj:999"));
        var learn=new Report.Source{status="ok",items=new[]{date,time,unknown,changed,done,Learn("同名")}};
        var rain=new Report.Source{status="partial",items=new[]{new Item()}};
        var report=new Report{at=100,results=new Dictionary<string,Report.Source>{{"learn",learn},{"rain",rain}}};
        using(var api=new Todoist("demo",fixture)) {
            var first=Sync.Run(api,report,"preview",null);
            Check(fixture.posts==0 && fixture.reads==6,"preview, pagination & 80-day windows");
            Check(first.create==3 && first.review==1 && first.completed==1 && first.update==1,"dedup");
            Check(first.skipped.Single()=="雨课堂","partial");
            Check((string)first.rows[0].changes["due_date"]=="2028-01-01","date");
            Check((string)first.rows[1].changes["due_datetime"]=="2027-12-31T16:01:00Z","midnight");
            Check(first.rows[2].changes.Count==4,"no guessed date");
            report.at++;
            Reject(()=>Sync.Run(api,report,"sync",first.fingerprint),"重新预览");
            Check(fixture.posts==0,"stale preview");
            report.at--;
            var sync=Sync.Run(api,report,"sync",first.fingerprint);
            Check(sync.verified==4 && fixture.posts==4,"writes");
            Check(File.Exists(tempIndex),"link index written");
            var idxRaw=ProtectedData.Unprotect(File.ReadAllBytes(tempIndex),null,DataProtectionScope.CurrentUser);
            var idxStore=Json.Deserialize<LinkIndex.Store>(Encoding.UTF8.GetString(idxRaw));
            Check(idxStore.byKey["wl:日期"].submitId=="xs_date" && idxStore.byKey["wl:日期"].courseId=="c","index learn submitId");
            Check(idxStore.byTaskId[previous.id]=="wl:调整" && idxStore.byTaskId["new1"]=="wl:日期","index taskId mapping");
            Check(!Encoding.UTF8.GetString(File.ReadAllBytes(tempIndex)).Contains("xs_date"),"dpapi encrypted index");
            Check(previous.content=="自定标题" && previous.description.EndsWith("11:36\n同步标识：oj:123\n手写") &&
                  previous.description.Contains("2028-02-01") && previous.priority==2,"note and P3");
            previous.due.date="2028-02-01T11:36:00";
            Check(Sync.Run(api,report,"auto",null).same==4 && fixture.posts==4,"idempotent");
            learn.status="error";
            Reject(()=>Sync.Run(api,report,"auto",null),"所有平台");
            rain.status="ok";
            var one=new Item{course="示例",courseId="2",title="题",sourceId="a",submitId="leaf_a",key="yk:2:题"};
            var two=new Item{course="示例",courseId="2",title="题",sourceId="b",key="yk:2:题"};
            rain.items=new[]{one,two};
            Check(Sync.Run(api,report,"auto",null).review==2 && fixture.posts==4,"key collision");
            var badSubmit=new Item{course="示例",courseId="2",title="题",sourceId="a",submitId="../bad",key="yk:2:题"};
            Reject(()=>badSubmit.Validate(false),"异常");
            rain.items=new[]{one};
            Check(LinkIndex.Update(report,null)==1,"standalone index mode");
            var idxRaw2=ProtectedData.Unprotect(File.ReadAllBytes(tempIndex),null,DataProtectionScope.CurrentUser);
            var idxStore2=Json.Deserialize<LinkIndex.Store>(Encoding.UTF8.GetString(idxRaw2));
            Check(idxStore2.byKey["yk:2:题"].submitId=="leaf_a" && idxStore2.byKey.ContainsKey("wl:日期"),"index merges platforms");
            fixture.repeat=true;
            Reject(()=>Sync.Run(api,report,"auto",null),"游标重复");
            Check(fixture.posts==4,"failed list");
            fixture.repeat=false;
            fixture.wrong=true;
            Reject(()=>Sync.Run(api,report,"auto",null),"回读");
            Check(fixture.posts==5 && fixture.open.Last().description=="来源：雨课堂\n截止（北京时间）：未注明\n同步标识：yk:2:题","rain");
            fixture.wrong=false;

            // Cleanup tests: delete matched open task, keep completed/OJ/recurring/duplicate/unmarked tasks
            var recur=Learn("周期");
            var recurTask=Existing(recur,"");
            recurTask.due=new RemoteTask.Due{date="2028-03-01",is_recurring=true};
            fixture.open.Add(recurTask);
            var dup=Learn("重复");
            fixture.open.Add(Existing(dup,""));
            fixture.open.Add(Existing(dup,""));
            var cleanReport=new Report{
                at=200,
                results=new Dictionary<string,Report.Source>{
                    {"learn",new Report.Source{status="ok",items=new[]{date,changed,done,recur,dup,Learn("同名")}}},
                    {"rain",new Report.Source{status="ok",items=new[]{one}}}
                }
            };
            var cleaned=Sync.Cleanup(api,cleanReport);
            // date + one deleted; changed(OJ) + recur + dup -> review; done(completed) + 同名(unmarked) -> notFound
            Check(cleaned.deleted==2 && cleaned.verified==2 && cleaned.review==3 && cleaned.notFound==2,"cleanup counts");
            Check(fixture.deletes==2,"delete calls");
            Check(fixture.open.Any(t=>t.id==previous.id),"OJ task preserved");
            Check(fixture.open.Any(t=>t.id==recurTask.id),"recurring task preserved");
            Check(fixture.open.Any(t=>t.id==hand.id),"unmarked task preserved");
            Check(fixture.closed.Count==1,"completed task preserved");
            var idxAfterClean=Json.Deserialize<LinkIndex.Store>(Encoding.UTF8.GetString(
                ProtectedData.Unprotect(File.ReadAllBytes(tempIndex),null,DataProtectionScope.CurrentUser)));
            Check(!idxAfterClean.byKey.ContainsKey("wl:日期") && !idxAfterClean.byKey.ContainsKey("yk:2:题") &&
                  idxAfterClean.byKey.ContainsKey("wl:调整"),"cleanup prunes deleted link index entries");

            // Soft-delete readback (200 with is_deleted=true) succeeds
            fixture.softDelete=true;
            var softTarget=new Report{
                at=201,
                results=new Dictionary<string,Report.Source>{
                    {"learn",new Report.Source{status="ok",items=new[]{time}}}
                }
            };
            var softRes=Sync.Cleanup(api,softTarget);
            Check(softRes.deleted==1 && softRes.verified==1,"soft delete verified");
            fixture.softDelete=false;

            // Delete readback failure when task persists
            fixture.deleteSticky=true;
            var stickyTarget=new Report{
                at=202,
                results=new Dictionary<string,Report.Source>{
                    {"learn",new Report.Source{status="ok",items=new[]{unknown}}}
                }
            };
            Reject(()=>Sync.Cleanup(api,stickyTarget),"删除后回读仍存在");
            fixture.deleteSticky=false;
        }
        Reject(()=>new Todoist("demo",new Offline{shared=true}),"私有");
        TestOJ(tempIndex);
    }
    static void TestOJ(string tempIndex) {
        var wl=Learn("作业二","2028-02-01");
        wl.course="程序设计基础";wl.ojKey="oj:201";wl.ojCourseId="44";
        var pending=new Item{course=wl.course,courseId="44",key="oj:202",sourceId="202",title="大作业检验",due="2028-02-01T23:59:00+08:00"};
        var ac=new Item{course=wl.course,courseId="44",key="oj:201",sourceId="201",title=wl.title,wlKey=wl.key,passed=4,total=4};
        var fixture=new Offline();
        var old=Existing(wl,"保留备注");
        fixture.open.Add(old);
        var now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var oj=new Report.Source{status="ok",at=now,items=new[]{pending}};
        var learn=new Report.Source{status="ok",items=new[]{wl}};
        var report=new Report{at=now,results=new Dictionary<string,Report.Source>{{"learn",learn},{"oj",oj}}};
        using(var api=new Todoist("demo",fixture)) {
            var first=Sync.Run(api,report,"auto",null);
            Check(first.create==1 && first.update==1 && old.description.EndsWith("保留备注\n同步标识：oj:201"),"add OJ alias");
            Check(fixture.open.Last().priority==2 && fixture.open.Last().due.date=="2028-02-01T15:59:00Z","OJ P3 UTC");
            var raw=ProtectedData.Unprotect(File.ReadAllBytes(tempIndex),null,DataProtectionScope.CurrentUser);
            var index=Json.Deserialize<LinkIndex.Store>(Encoding.UTF8.GetString(raw));
            Check(index.byTaskId[old.id]=="oj:201" && index.byKey["oj:201"].courseId=="44" && index.byKey["oj:202"].sourceId=="202","OJ links");
            learn.items=new Item[0];oj.completed=new[]{ac};
            oj.cached=true;
            Check(Sync.Run(api,report,"auto",null).close==0,"never close cached AC");
            oj.cached=false;ac.passed=3;
            Check(Sync.Run(api,report,"auto",null).close==0,"not all passed");
            ac.passed=4;
            var exported=Json.Deserialize<Report>(Json.Serialize(report));
            var rawOJ=exported.results["oj"];
            var answer=rawOJ.completed.Single();
            answer.complete=true;answer.total=0;answer.wlKey=null;
            answer.problems=Enumerable.Range(1,4).Select(i=>new Item.Problem{id=i.ToString(),ac=true}).ToArray();
            rawOJ.verified=new[]{wl};
            Check(Sync.Run(api,exported,"preview",null).close==0,"export requires exclusions applied");
            rawOJ.eligible=new[]{ac.key};
            Check(Sync.Run(api,exported,"preview",null).close==1,"export verifies AC");
            answer.problems[0].ac=false;
            Check(Sync.Run(api,exported,"preview",null).close==0,"export never trusts complete without AC");
            var plan=Sync.Run(api,report,"preview",null);
            Check(plan.close==1 && fixture.closed.Count==0,"preview AC");
            fixture.wrong=true;
            Reject(()=>Sync.Run(api,report,"sync",plan.fingerprint),"已变化");
            fixture.wrong=false;
            Check(Sync.Run(api,report,"sync",plan.fingerprint).verified==1 && fixture.closed.Single()==old,"close verified");
            Check(Sync.Run(api,report,"auto",null).close==0 && fixture.posts==3,"no repeat close");
        }
    }
}
