using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

static class HostConfig {
    const string ExpectedName = "cn.thu.homework.todoist";
    static readonly Regex OriginRegex = new Regex(@"\Achrome-extension://[a-p]{32}/\z", RegexOptions.CultureInvariant);
    static readonly Regex ProjectRegex = new Regex(@"\A[a-zA-Z0-9]+\z", RegexOptions.CultureInvariant);

    class HostManifest {
        public string name;
        public string[] allowed_origins;
    }

    static string BaseDir {
        get { return AppDomain.CurrentDomain.BaseDirectory; }
    }

    public static bool IsAllowedOrigin(string origin) {
        if (String.IsNullOrEmpty(origin) || !OriginRegex.IsMatch(origin)) return false;
        string path = Path.Combine(BaseDir, "host.json");
        if (!File.Exists(path)) return false;
        try {
            var json = new JavaScriptSerializer();
            var manifest = json.Deserialize<HostManifest>(File.ReadAllText(path, Encoding.UTF8));
            if (manifest == null || manifest.name != ExpectedName || manifest.allowed_origins == null) return false;
            foreach (string allowed in manifest.allowed_origins) {
                if (OriginRegex.IsMatch(allowed ?? "") && String.Equals(allowed, origin, StringComparison.Ordinal)) {
                    return true;
                }
            }
            return false;
        } catch {
            return false;
        }
    }

    public static string RequireProjectId() {
        string path = Path.Combine(BaseDir, "project.txt");
        if (!File.Exists(path)) {
            throw new SyncError("尚未绑定 Todoist 项目「课程作业」，请在 TodoFly 中完成联动");
        }
        string project = File.ReadAllText(path, Encoding.UTF8).Trim();
        if (!ProjectRegex.IsMatch(project)) {
            throw new SyncError("project.txt 中的项目 ID 无效，请在 TodoFly 中重新联动");
        }
        return project;
    }
}
