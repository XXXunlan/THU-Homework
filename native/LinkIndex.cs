using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

static class LinkIndex {
    const long RetainMs = 180L * 86400L * 1000L;
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };

    internal static string PathOverride;

    public static string FilePath {
        get {
            if (!String.IsNullOrEmpty(PathOverride)) return PathOverride;
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "THU-Homework", "links.dat");
        }
    }

    public class Entry {
        public string site, courseId, sourceId, submitId;
        public long updatedAt;
    }

    public class Store {
        public int version = 1;
        public long updatedAt;
        public Dictionary<string, Entry> byKey = new Dictionary<string, Entry>();
        public Dictionary<string, string> byTaskId = new Dictionary<string, string>();
    }

    static Store Load() {
        var path = FilePath;
        if (!File.Exists(path)) return new Store();
        try {
            var raw = ProtectedData.Unprotect(File.ReadAllBytes(path), null, DataProtectionScope.CurrentUser);
            var store = Json.Deserialize<Store>(Encoding.UTF8.GetString(raw));
            if (store == null) return new Store();
            if (store.byKey == null) store.byKey = new Dictionary<string, Entry>();
            if (store.byTaskId == null) store.byTaskId = new Dictionary<string, string>();
            return store;
        } catch {
            return new Store();
        }
    }

    static void Save(Store store) {
        var path = FilePath;
        var dir = Path.GetDirectoryName(path);
        if (!String.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        var plain = Encoding.UTF8.GetBytes(Json.Serialize(store));
        var protectedBytes = ProtectedData.Protect(plain, null, DataProtectionScope.CurrentUser);
        var tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try {
            File.WriteAllBytes(tmp, protectedBytes);
            if (File.Exists(path)) File.Replace(tmp, path, null);
            else File.Move(tmp, path);
        } finally {
            try { if (File.Exists(tmp)) File.Delete(tmp); } catch {}
        }
    }

    public static int Update(Report report, Dictionary<string, string> taskToKey) {
        if (report == null || report.results == null) throw new SyncError("缺少作业报告数据");
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var store = Load();
        int touched = 0;

        Report.Source oj;
        bool fresh=report.results.TryGetValue("oj",out oj) && oj!=null && oj.Fresh();
        foreach (string site in new[] { "learn", "rain", "oj" }) {
            if(site=="oj" && !fresh) continue;
            Report.Source source;
            if (!report.results.TryGetValue(site, out source) || source == null || source.status != "ok" || source.items == null)
                continue;
            var entries=source.items.AsEnumerable();
            if(site=="oj") entries=entries.Concat(source.CompletedItems());
            foreach (var item in entries) {
                if(item.ojKey!=null && !fresh) continue;
                item.Validate(site,site=="oj" && item.total>0);
                if(item.ojKey!=null) {
                    store.byKey[item.ojKey]=new Entry {site="oj", courseId=item.ojCourseId,
                        sourceId=item.ojKey.Substring(3),updatedAt=now};
                    touched++;
                }
                Entry prior;
                string submitId = String.IsNullOrEmpty(item.submitId) ? null : item.submitId;
                if (submitId == null && store.byKey.TryGetValue(item.key, out prior) &&
                    prior != null && prior.site == site && prior.courseId == item.courseId && prior.sourceId == item.sourceId) {
                    submitId = prior.submitId;
                }
                store.byKey[item.key] = new Entry {
                    site = site,
                    courseId = item.courseId,
                    sourceId = item.sourceId,
                    submitId = submitId,
                    updatedAt = now
                };
                touched++;
            }
        }

        if (taskToKey != null) {
            foreach (var kv in taskToKey) {
                if (!String.IsNullOrEmpty(kv.Key) && !String.IsNullOrEmpty(kv.Value) && store.byKey.ContainsKey(kv.Value))
                    store.byTaskId[kv.Key] = kv.Value;
            }
        }

        var cutoff = now - RetainMs;
        foreach (var oldKey in store.byKey.Where(kv => kv.Value == null || kv.Value.updatedAt < cutoff).Select(kv => kv.Key).ToArray()) {
            store.byKey.Remove(oldKey);
        }
        foreach (var orphan in store.byTaskId.Where(kv => String.IsNullOrEmpty(kv.Value) || !store.byKey.ContainsKey(kv.Value)).Select(kv => kv.Key).ToArray()) {
            store.byTaskId.Remove(orphan);
        }

        store.version = 1;
        store.updatedAt = now;
        Save(store);
        return touched;
    }

    public static void TryUpdate(Report report, Dictionary<string, string> taskToKey) {
        try { Update(report, taskToKey); } catch {}
    }

    public static void TryRemove(IEnumerable<string> taskIds, IEnumerable<string> keys) {
        try {
            if (!File.Exists(FilePath)) return;
            var store = Load();
            bool changed = false;
            if (taskIds != null) {
                foreach (var id in taskIds) {
                    if (!String.IsNullOrEmpty(id) && store.byTaskId.Remove(id)) changed = true;
                }
            }
            if (keys != null) {
                foreach (var k in keys) {
                    if (!String.IsNullOrEmpty(k) && store.byKey.Remove(k)) changed = true;
                }
                foreach (var orphan in store.byTaskId.Where(kv => String.IsNullOrEmpty(kv.Value) || !store.byKey.ContainsKey(kv.Value)).Select(kv => kv.Key).ToArray()) {
                    store.byTaskId.Remove(orphan);
                    changed = true;
                }
            }
            if (changed) {
                store.updatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                Save(store);
            }
        } catch {}
    }
}
