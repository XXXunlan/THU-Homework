using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using TodoFly.Plugins;

namespace TodoFly.Plugin.ThuHomework;

public sealed partial class ThuHomeworkPlugin : ITodoFlyPlugin
{
    const string MarkerPrefix = "同步标识：";
    const string DefaultPipeName = "THU.Homework.RefreshBridge";
    const int TodoistP3 = 2;

    static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNameCaseInsensitive = true
    };

    [GeneratedRegex(@"^[\w-]+$")]
    private static partial Regex SafeIdRegex();

    sealed class LinkEntry
    {
        public string? Site { get; set; }
        public string? CourseId { get; set; }
        public string? SourceId { get; set; }
        public string? SubmitId { get; set; }
        public long UpdatedAt { get; set; }
    }

    sealed class LinkStore
    {
        public int Version { get; set; }
        public long UpdatedAt { get; set; }
        public Dictionary<string, LinkEntry>? ByKey { get; set; }
        public Dictionary<string, string>? ByTaskId { get; set; }
    }

    sealed class BridgeResponse
    {
        public bool Ok { get; set; }
        public bool Synced { get; set; }
        public int Items { get; set; }
        public string? Error { get; set; }
    }

    IPluginHost? host;
    string indexPath = "";
    DateTime cachedStamp;
    long cachedLength = -1;
    bool hasIndexFile;
    Dictionary<string, LinkEntry> byKey = new(StringComparer.Ordinal);
    Dictionary<string, string> byTaskId = new(StringComparer.Ordinal);

    public string? StatusText
    {
        get
        {
            RefreshIfChanged();
            if (!hasIndexFile || byKey.Count == 0)
                return "仅按同步标识识别，刷新清华作业清单后可直达提交页";
            int direct = byKey.Values.Count(e => IsSafeId(e.CourseId) && IsSafeId(e.SubmitId));
            return direct > 0
                ? $"已索引 {byKey.Count} 项作业（{direct} 项直达提交页）"
                : $"已索引 {byKey.Count} 项作业链接";
        }
    }

    public string? RefreshingStatusText => "正在刷新清华作业…";

    public void Initialize(IPluginHost pluginHost)
    {
        host = pluginHost;
        indexPath = Path.Combine(pluginHost.LocalAppDataDirectory, "THU-Homework", "links.dat");
        cachedStamp = default;
        cachedLength = -1;
        RefreshIfChanged(force: true);
    }

    public void Reload() => RefreshIfChanged(force: true);

    public async Task<PluginRefreshResult?> RefreshAsync(CancellationToken cancellationToken)
    {
        var envPipe = Environment.GetEnvironmentVariable("THU_HOMEWORK_BRIDGE_PIPE");
        var pipeName = !string.IsNullOrWhiteSpace(envPipe) && Regex.IsMatch(envPipe, @"^[A-Za-z0-9._-]{1,128}$")
            ? envPipe
            : DefaultPipeName;

        try
        {
            using var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
            using (var connectCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken))
            {
                connectCts.CancelAfter(300);
                try
                {
                    await client.ConnectAsync(connectCts.Token).ConfigureAwait(false);
                }
                catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
                {
                    return new PluginRefreshResult(Triggered: false, Succeeded: true, Message: "未连上 Edge 扩展");
                }
                catch (IOException)
                {
                    return new PluginRefreshResult(Triggered: false, Succeeded: true, Message: "未连上 Edge 扩展");
                }
            }

            using var reader = new StreamReader(client, new UTF8Encoding(false), false, 1024, leaveOpen: true);
            using var writer = new StreamWriter(client, new UTF8Encoding(false), 1024, leaveOpen: true) { AutoFlush = true };

            var payload = JsonSerializer.Serialize(new { action = "refresh", id = Guid.NewGuid().ToString("N") });
            await writer.WriteLineAsync(payload.AsMemory(), cancellationToken).ConfigureAwait(false);

            using var waitCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            waitCts.CancelAfter(TimeSpan.FromSeconds(45));
            string? line;
            try
            {
                line = await reader.ReadLineAsync(waitCts.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                RefreshIfChanged(force: true);
                return new PluginRefreshResult(Triggered: true, Succeeded: false, Message: "清华作业刷新超时，请在 Edge 查看");
            }

            RefreshIfChanged(force: true);
            if (string.IsNullOrWhiteSpace(line))
                return new PluginRefreshResult(Triggered: true, Succeeded: false, Message: "清华作业扩展连接已断开");

            BridgeResponse? resp;
            try { resp = JsonSerializer.Deserialize<BridgeResponse>(line, JsonOptions); }
            catch { return new PluginRefreshResult(Triggered: true, Succeeded: false, Message: "清华作业刷新返回格式异常"); }

            if (resp == null)
                return new PluginRefreshResult(Triggered: true, Succeeded: false, Message: "清华作业刷新未返回结果");

            if (resp.Ok)
            {
                return new PluginRefreshResult(
                    Triggered: true,
                    Succeeded: true,
                    Message: resp.Synced ? "已刷新清华作业" : "已刷新作业索引");
            }

            return new PluginRefreshResult(
                Triggered: true,
                Succeeded: false,
                Message: string.IsNullOrWhiteSpace(resp.Error) ? "清华作业刷新未完整，请在 Edge 查看" : resp.Error);
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch
        {
            return new PluginRefreshResult(Triggered: true, Succeeded: false, Message: "清华作业刷新异常");
        }
    }

    public TaskDecoration? Decorate(TodoFlyTask task)
    {
        RefreshIfChanged();

        var parsed = ParseSyncMarker(task.Details);
        LinkEntry? entry = null;

        if (parsed != null && byKey.TryGetValue(parsed.Value.Key, out var keyEntry))
        {
            entry = keyEntry;
        }
        else if (!string.IsNullOrEmpty(task.Id) &&
                 byTaskId.TryGetValue(task.Id, out var mappedKey) &&
                 byKey.TryGetValue(mappedKey, out var taskEntry))
        {
            entry = taskEntry;
            parsed ??= ParseKey(mappedKey);
        }

        if (parsed == null && entry == null) return null;

        string? site = NormalizeSite(entry?.Site) ?? parsed?.Site;
        if (site == null) return null;

        string? courseId = SafeIdOrNull(entry?.CourseId) ?? SafeIdOrNull(parsed?.CourseId);
        string? submitId = SafeIdOrNull(entry?.SubmitId);

        string url;
        bool direct;
        string platformName;
        string rowTooltip;
        string detailSubtitle;

        if (site == "oj")
        {
            if (!Regex.IsMatch(courseId ?? "", @"\A[1-9][0-9]{0,17}\z") ||
                !Regex.IsMatch(entry?.SourceId ?? "", @"\A[1-9][0-9]{0,17}\z")) return null;
            platformName = "OJ";
            url = $"http://166.111.236.164:6080/tyche/#!html/Task.html&gid={courseId}&tid={entry!.SourceId}";
            direct = true;
            rowTooltip = "打开 Tyche OJ 作业题目列表";
            detailSubtitle = "直达作业题目列表";
        }
        else if (site == "learn")
        {
            platformName = "网络学堂";
            if (courseId != null && submitId != null)
            {
                url = $"https://learn.tsinghua.edu.cn/f/wlxt/kczy/zy/student/tijiao?wlkcid={Uri.EscapeDataString(courseId)}&xszyid={Uri.EscapeDataString(submitId)}";
                direct = true;
                rowTooltip = "直达网络学堂作业提交页";
                detailSubtitle = "直达提交页";
            }
            else if (courseId != null)
            {
                url = $"https://learn.tsinghua.edu.cn/f/wlxt/kczy/zy/student/beforePageList?wlkcid={Uri.EscapeDataString(courseId)}";
                direct = false;
                rowTooltip = "打开网络学堂课程作业列表";
                detailSubtitle = "课程作业列表";
            }
            else
            {
                url = "https://learn.tsinghua.edu.cn/f/wlxt/index/course/student/";
                direct = false;
                rowTooltip = "打开网络学堂（在 Edge 刷新清华作业清单后可直达提交页）";
                detailSubtitle = "网络学堂首页";
            }
        }
        else
        {
            platformName = "荷塘雨课堂";
            if (courseId != null && submitId != null)
            {
                url = $"https://pro.yuketang.cn/ai-workspace/lms-graph/{Uri.EscapeDataString(courseId)}/exercise/{Uri.EscapeDataString(submitId)}?is_chapter=1";
                direct = true;
                rowTooltip = "直达荷塘雨课堂作业页";
                detailSubtitle = "直达作业页";
            }
            else if (courseId != null)
            {
                url = $"https://pro.yuketang.cn/v2/web/studentLog/{Uri.EscapeDataString(courseId)}";
                direct = false;
                rowTooltip = "打开荷塘雨课堂课程作业页";
                detailSubtitle = "课程作业页";
            }
            else
            {
                url = "https://pro.yuketang.cn/v2/web/index";
                direct = false;
                rowTooltip = "打开荷塘雨课堂";
                detailSubtitle = "雨课堂首页";
            }
        }

        string accentLight = site == "oj" ? "686E77" : site == "learn" ? "7B3FA0" : "1D63D5";
        string accentDark = site == "oj" ? "CED2D8" : site == "learn" ? "C79BF2" : "82B4FF";

        _ = direct;
        return new TaskDecoration(
            HidePriority: task.Priority == TodoistP3,
            RowAction: new TaskAction(
                Label: site == "oj" ? "去 OJ" : "去提交",
                Url: url,
                Tooltip: rowTooltip,
                AccentLight: accentLight,
                AccentDark: accentDark),
            DetailAction: new TaskAction(
                Label: site == "oj" ? "前往 OJ 做题" : $"前往{platformName}提交",
                Url: url,
                Tooltip: rowTooltip,
                Subtitle: detailSubtitle,
                AccentLight: accentLight,
                AccentDark: accentDark));
    }

    public void Dispose()
    {
        byKey.Clear();
        byTaskId.Clear();
        host = null;
    }

    void RefreshIfChanged(bool force = false)
    {
        if (host == null || string.IsNullOrEmpty(indexPath)) return;
        try
        {
            var info = new FileInfo(indexPath);
            if (!info.Exists)
            {
                if (hasIndexFile || force)
                {
                    hasIndexFile = false;
                    cachedStamp = default;
                    cachedLength = -1;
                    byKey = new(StringComparer.Ordinal);
                    byTaskId = new(StringComparer.Ordinal);
                }
                return;
            }

            if (!force && hasIndexFile && info.LastWriteTimeUtc == cachedStamp && info.Length == cachedLength)
                return;

            var encrypted = File.ReadAllBytes(indexPath);
            var raw = host.UnprotectCurrentUser(encrypted);
            if (raw == null || raw.Length == 0) return;

            var store = JsonSerializer.Deserialize<LinkStore>(Encoding.UTF8.GetString(raw), JsonOptions);
            byKey = store?.ByKey != null
                ? new Dictionary<string, LinkEntry>(store.ByKey, StringComparer.Ordinal)
                : new Dictionary<string, LinkEntry>(StringComparer.Ordinal);
            byTaskId = store?.ByTaskId != null
                ? new Dictionary<string, string>(store.ByTaskId, StringComparer.Ordinal)
                : new Dictionary<string, string>(StringComparer.Ordinal);
            hasIndexFile = true;
            cachedStamp = info.LastWriteTimeUtc;
            cachedLength = info.Length;
        }
        catch
        {
            // Keep prior cache or empty state on transient read error.
        }
    }

    (string Site, string Key, string? CourseId)? ParseSyncMarker(string? details)
    {
        if (string.IsNullOrEmpty(details)) return null;
        (string Site, string Key, string? CourseId)? fallback = null;
        foreach (var rawLine in details.Split('\n'))
        {
            var line = rawLine.Trim();
            if (!line.StartsWith(MarkerPrefix, StringComparison.Ordinal)) continue;
            var key = line[MarkerPrefix.Length..].Trim();
            if (key.StartsWith("oj:", StringComparison.Ordinal) && byKey.TryGetValue(key, out var oj) &&
                oj.Site == "oj" && key == "oj:" + oj.SourceId) return ("oj", key, oj.CourseId);
            fallback ??= ParseKey(key);
        }
        return fallback;
    }

    static (string Site, string Key, string? CourseId)? ParseKey(string key)
    {
        if (key.StartsWith("wl:", StringComparison.Ordinal))
        {
            var id = key[3..];
            if (IsSafeId(id)) return ("learn", key, null);
        }
        else if (key.StartsWith("yk:", StringComparison.Ordinal))
        {
            var rest = key[3..];
            var sep = rest.IndexOf(':');
            if (sep > 0 && sep < rest.Length - 1)
            {
                var cid = rest[..sep];
                if (IsSafeId(cid)) return ("rain", key, cid);
            }
        }
        return null;
    }

    static string? NormalizeSite(string? site) => site switch
    {
        "learn" => "learn",
        "rain" => "rain",
        "oj" => "oj",
        _ => null
    };

    static bool IsSafeId(string? value) => !string.IsNullOrEmpty(value) && SafeIdRegex().IsMatch(value);

    static string? SafeIdOrNull(string? value) => IsSafeId(value) ? value : null;
}
