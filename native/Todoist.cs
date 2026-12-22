using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Fields = System.Collections.Generic.Dictionary<string,object>;

class SyncError : Exception {
    public SyncError(string message) : base(message) {}
}

class RemoteTask {
    public string id, project_id, content, description;
    public int priority;
    public bool is_deleted, @checked;
    public string completed_at;
    public Due due;
    public class Due {
        public string date, datetime, timezone;
        public bool is_recurring;
    }
}

interface ITasks {
    string Project {get;}
    List<RemoteTask> List(bool completed);
    RemoteTask Write(string id, Fields fields);
    void Close(RemoteTask original);
    void Delete(string id);
}

sealed class Todoist : IDisposable, ITasks {
    readonly HttpClient client;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    DateTime created;
    public string Project {get; private set;}
    class ProjectInfo {
        public string id, name, created_at;
        public bool? is_shared, shared;
        public bool is_archived, is_deleted;
    }
    class Page {
        public RemoteTask[] results, items;
        public string next_cursor;
    }

    public Todoist(string project) {
        if (!Regex.IsMatch(project, @"^[a-zA-Z0-9]+$")) throw new SyncError("项目 ID 无效");
        Project = project;
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        client = new HttpClient(new HttpClientHandler { AllowAutoRedirect=false, UseCookies=false }) {
            BaseAddress=new Uri("https://api.todoist.com/api/v1/"), Timeout=TimeSpan.FromSeconds(20)
        };
        try {
            var file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                    "TodoFly", "account.dat");
            var token = ProtectedData.Unprotect(File.ReadAllBytes(file), null, DataProtectionScope.CurrentUser);
            try { client.DefaultRequestHeaders.Authorization =
                      new AuthenticationHeaderValue("Bearer", Encoding.UTF8.GetString(token)); }
            finally { Array.Clear(token,0,token.Length); }
        } catch { throw new SyncError("无法读取当前 Windows 用户的 TodoFly 授权，请检查 TodoFly 登录"); }
        CheckProject();
    }
#if OFFLINE_TEST
    internal Todoist(string project, HttpMessageHandler fake) {
        Project=project;
        client=new HttpClient(fake) { BaseAddress=new Uri("https://todoist.invalid/api/v1/") };
        CheckProject();
    }
#endif
    void CheckProject() {
        var info = Request<ProjectInfo>("projects/"+Project);
        if (info.id!=Project || info.name!="课程作业" || (info.is_shared ?? info.shared)!=false ||
            info.is_archived || info.is_deleted)
            throw new SyncError("请核对 Todoist 项目 ID、名称「课程作业」和私有状态");
        created = DateTimeOffset.Parse(info.created_at).UtcDateTime;
    }

    T Request<T>(string path, Fields body=null) {
        string stage = body==null ? "读取 "+path.Split('?')[0] : "写入任务";
        try {
            using (var message = new HttpRequestMessage(body==null ? HttpMethod.Get : HttpMethod.Post,path)) {
                if (body!=null) message.Content = new StringContent(json.Serialize(body),Encoding.UTF8,"application/json");
                using (var response = client.SendAsync(message).GetAwaiter().GetResult()) {
                    if (!response.IsSuccessStatusCode) throw new SyncError(stage+" 失败，HTTP "+(int)response.StatusCode);
                    return json.Deserialize<T>(response.Content.ReadAsStringAsync().GetAwaiter().GetResult());
                }
            }
        } catch (SyncError) { throw; }
        catch (Exception e) { throw new SyncError(stage+" 失败，"+e.GetBaseException().GetType().Name); }
    }

    void Pages(string path, bool completed, Dictionary<string,RemoteTask> all) {
        string cursor = null;
        var seen = new HashSet<string>();
        do {
            var page = Request<Page>(path+(cursor==null ? "" : "&cursor="+Uri.EscapeDataString(cursor)));
            var tasks = completed ? page.items : page.results;
            if (tasks==null) throw new SyncError("Todoist 列表格式变化，已停止");
            foreach(var item in tasks) {
                if (item.project_id!=Project || String.IsNullOrWhiteSpace(item.content) ||
                    !Regex.IsMatch(item.id, @"^[a-zA-Z0-9]+$")) throw new SyncError("Todoist 任务字段异常");
                all[item.id]=item;
            }
            cursor=page.next_cursor;
            if (!seen.Add(cursor)) throw new SyncError("Todoist 分页游标重复");
        } while (!String.IsNullOrEmpty(cursor));
    }
    static string Stamp(DateTime utc) { return utc.ToString("yyyy-MM-ddTHH:mm:ssZ"); }
    public List<RemoteTask> List(bool completed) {
        var all = new Dictionary<string,RemoteTask>();
        string query = "?project_id="+Project+"&limit=200";
        if (!completed) Pages("tasks"+query,false,all);
        else {
            // Overlap the boundaries. Project creation is the earliest possible completion.
            var until=DateTime.UtcNow.AddSeconds(2);
            if (created>=until) throw new SyncError("请检查本机时钟");
            for(var from=created.AddSeconds(-1);from<until;from=from.AddDays(80)) {
                var to=from.AddDays(80).AddSeconds(1);
                Pages("tasks/completed/by_completion_date"+query+"&since="+Stamp(from)+
                      "&until="+Stamp(to>until ? until : to), true, all);
            }
        }
        return new List<RemoteTask>(all.Values);
    }
    public RemoteTask Write(string id, Fields fields) {
        var task=Request<RemoteTask>(id==null ? "tasks" : "tasks/"+id,fields);
        if(task==null || !Regex.IsMatch(task.id,@"^[a-zA-Z0-9]+$") || (id!=null && task.id!=id))
            throw new SyncError("写入返回的任务编号异常");
        return Request<RemoteTask>("tasks/"+task.id);
    }
    public void Close(RemoteTask original) {
        var path="tasks/"+original.id;
        var task=Request<RemoteTask>(path);
        if(task==null || task.id!=original.id || task.project_id!=Project || task.is_deleted || task.@checked || task.completed_at!=null ||
           task.description!=original.description || task.content!=original.content ||
           (task.due!=null && task.due.is_recurring) || json.Serialize(task.due)!=json.Serialize(original.due))
            throw new SyncError("待完成任务已变化");
        using(var response=client.PostAsync(path+"/close",null).GetAwaiter().GetResult()) {
            if(!response.IsSuccessStatusCode) throw new SyncError("完成任务失败，HTTP "+(int)response.StatusCode);
        }
        if(!List(true).Any(t=>t.id==original.id)) throw new SyncError("完成后未在已完成列表中找到任务");
    }
    public void Delete(string id) {
        if(id==null || !Regex.IsMatch(id,@"^[a-zA-Z0-9]+$"))
            throw new SyncError("待清理的任务编号异常");
        try {
            using(var message=new HttpRequestMessage(HttpMethod.Delete,"tasks/"+id))
            using(var response=client.SendAsync(message).GetAwaiter().GetResult()) {
                if(!response.IsSuccessStatusCode)
                    throw new SyncError("删除任务 失败，HTTP "+(int)response.StatusCode);
            }
            using(var check=new HttpRequestMessage(HttpMethod.Get,"tasks/"+id))
            using(var response=client.SendAsync(check).GetAwaiter().GetResult()) {
                if(response.StatusCode==HttpStatusCode.NotFound || response.StatusCode==HttpStatusCode.Gone) return;
                if(!response.IsSuccessStatusCode)
                    throw new SyncError("删除回读 失败，HTTP "+(int)response.StatusCode);
                var task=json.Deserialize<RemoteTask>(response.Content.ReadAsStringAsync().GetAwaiter().GetResult());
                if(task!=null && task.is_deleted) return;
                throw new SyncError("删除后回读仍存在");
            }
        } catch(SyncError) { throw; }
        catch(Exception e) { throw new SyncError("删除任务 失败，"+e.GetBaseException().GetType().Name); }
    }
    public void Dispose() {client.Dispose();}
}
