using System;
using System.Collections.Concurrent;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

static class Bridge {
    internal static string PipeNameOverride;
    internal static string MutexNameOverride;
    internal static string StopEventNameOverride;

    static string PipeName {
        get { return String.IsNullOrEmpty(PipeNameOverride) ? "THU.Homework.RefreshBridge" : PipeNameOverride; }
    }
    static string MutexName {
        get { return String.IsNullOrEmpty(MutexNameOverride) ? @"Local\THU.Homework.Bridge" : MutexNameOverride; }
    }
    static string StopEventName {
        get { return String.IsNullOrEmpty(StopEventNameOverride) ? @"Local\THU.Homework.Bridge.Stop" : StopEventNameOverride; }
    }

    class PipeRequest {
        public string action, id;
    }

    class ExtensionMessage {
        public string mode, id, error;
        public bool ok, synced;
        public int items;
    }

    static PipeSecurity CreateCurrentUserPipeSecurity() {
        var security = new PipeSecurity();
        using (var identity = WindowsIdentity.GetCurrent()) {
            security.AddAccessRule(new PipeAccessRule(
                identity.User,
                PipeAccessRights.ReadWrite | PipeAccessRights.CreateNewInstance,
                AccessControlType.Allow));
        }
        return security;
    }

    static string Serialize(object obj) {
        return new JavaScriptSerializer().Serialize(obj);
    }

    static T Deserialize<T>(string raw) {
        return new JavaScriptSerializer().Deserialize<T>(raw);
    }

    public static void Run(Stream stdin, Stream stdout) {
        var stdoutLock = new object();
        Action<object> sendToEdge = payload => {
            lock (stdoutLock) {
                Host.WriteFrame(stdout, payload);
            }
        };

        using (var mutex = new Mutex(false, MutexName)) {
            bool acquired = false;
            try {
                acquired = mutex.WaitOne(0);
            } catch (AbandonedMutexException) {
                acquired = true;
            }
            if (!acquired) {
                try { sendToEdge(new { type = "busy" }); } catch {}
                return;
            }
            try {
                RunCore(stdin, sendToEdge);
            } finally {
                try { mutex.ReleaseMutex(); } catch {}
            }
        }
    }

    static void RunCore(Stream stdin, Action<object> sendToEdge) {
        var pending = new ConcurrentDictionary<string, TaskCompletionSource<string>>(StringComparer.Ordinal);
        using (var cts = new CancellationTokenSource())
        using (var stopEvent = new EventWaitHandle(false, EventResetMode.ManualReset, StopEventName)) {
            stopEvent.Reset();
            var reg = ThreadPool.RegisterWaitForSingleObject(stopEvent, (_, __) => {
                try { cts.Cancel(); } catch {}
            }, null, -1, true);

            var reader = new Thread(() => {
                try {
                    while (!cts.IsCancellationRequested) {
                        var raw = Host.ReadRawFrame(stdin);
                        if (raw == null) break;
                        ExtensionMessage msg;
                        try { msg = Deserialize<ExtensionMessage>(raw); }
                        catch { continue; }
                        if (msg == null || msg.mode != "bridge_done" || String.IsNullOrEmpty(msg.id)) continue;
                        TaskCompletionSource<string> tcs;
                        if (pending.TryRemove(msg.id, out tcs)) {
                            tcs.TrySetResult(Serialize(new {
                                ok = msg.ok,
                                synced = msg.synced,
                                items = msg.items,
                                error = msg.error
                            }));
                        }
                    }
                } catch {
                } finally {
                    try { cts.Cancel(); } catch {}
                }
            }) { IsBackground = true, Name = "THU.Bridge.Stdin" };
            reader.Start();

            try {
                sendToEdge(new { type = "ready" });
            } catch {
                cts.Cancel();
            }

            try {
                AcceptLoop(sendToEdge, pending, cts.Token);
            } finally {
                reg.Unregister(null);
                foreach (var kv in pending) {
                    kv.Value.TrySetResult(Serialize(new { ok = false, error = "Edge 扩展连接已断开" }));
                }
            }
        }
    }

    static void AcceptLoop(
        Action<object> sendToEdge,
        ConcurrentDictionary<string, TaskCompletionSource<string>> pending,
        CancellationToken ct) {
        var security = CreateCurrentUserPipeSecurity();
        while (!ct.IsCancellationRequested) {
            NamedPipeServerStream server = null;
            try {
                server = new NamedPipeServerStream(
                    PipeName,
                    PipeDirection.InOut,
                    4,
                    PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous,
                    4096,
                    4096,
                    security);

                var waitTask = Task.Factory.FromAsync(server.BeginWaitForConnection, server.EndWaitForConnection, null);
                using (ct.Register(() => { try { server.Dispose(); } catch {} })) {
                    waitTask.GetAwaiter().GetResult();
                }
                if (ct.IsCancellationRequested) {
                    server.Dispose();
                    break;
                }
                var client = server;
                server = null;
                Task.Run(() => HandleClientAsync(client, sendToEdge, pending, ct));
            } catch (Exception) {
                if (server != null) { try { server.Dispose(); } catch {} }
                if (ct.IsCancellationRequested) break;
                Thread.Sleep(150);
            }
        }
    }

    static async Task HandleClientAsync(
        NamedPipeServerStream client,
        Action<object> sendToEdge,
        ConcurrentDictionary<string, TaskCompletionSource<string>> pending,
        CancellationToken ct) {
        string reqId = null;
        try {
            using (client)
            using (var reader = new StreamReader(client, new UTF8Encoding(false), false, 1024, true))
            using (var writer = new StreamWriter(client, new UTF8Encoding(false), 1024, true) { AutoFlush = true }) {
                var readTask = reader.ReadLineAsync();
                if (await Task.WhenAny(readTask, Task.Delay(3000, ct)) != readTask) {
                    return;
                }
                var line = await readTask;
                if (String.IsNullOrWhiteSpace(line) || line.Length > 4096) {
                    await writer.WriteLineAsync(Serialize(new { ok = false, error = "请求格式无效" }));
                    return;
                }
                PipeRequest req = null;
                bool parseFailed = false;
                try { req = Deserialize<PipeRequest>(line); }
                catch { parseFailed = true; }
                if (parseFailed) {
                    await writer.WriteLineAsync(Serialize(new { ok = false, error = "请求解析失败" }));
                    return;
                }
                if (req == null || req.action != "refresh" || String.IsNullOrEmpty(req.id) || !Regex.IsMatch(req.id, @"\A[\w-]{1,64}\z")) {
                    await writer.WriteLineAsync(Serialize(new { ok = false, error = "不支持的操作" }));
                    return;
                }

                reqId = req.id;
                var tcs = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
                if (!pending.TryAdd(reqId, tcs)) {
                    await writer.WriteLineAsync(Serialize(new { ok = false, error = "重复请求编号" }));
                    return;
                }

                bool sendFailed = false;
                try {
                    sendToEdge(new { type = "refresh", id = reqId });
                } catch {
                    sendFailed = true;
                }
                if (sendFailed) {
                    TaskCompletionSource<string> removed;
                    pending.TryRemove(reqId, out removed);
                    await writer.WriteLineAsync(Serialize(new { ok = false, error = "无法通知 Edge 扩展" }));
                    return;
                }

                using (var waitCts = CancellationTokenSource.CreateLinkedTokenSource(ct)) {
                    waitCts.CancelAfter(TimeSpan.FromSeconds(55));
                    var delayTask = Task.Delay(Timeout.Infinite, waitCts.Token);
                    var done = await Task.WhenAny(tcs.Task, delayTask);
                    if (done == tcs.Task) {
                        await writer.WriteLineAsync(await tcs.Task);
                    } else {
                        TaskCompletionSource<string> removed;
                        pending.TryRemove(reqId, out removed);
                        await writer.WriteLineAsync(Serialize(new {
                            ok = false,
                            error = ct.IsCancellationRequested ? "Edge 扩展连接已断开" : "等待清华作业刷新超时"
                        }));
                    }
                }
            }
        } catch {
            if (reqId != null) {
                TaskCompletionSource<string> ignored;
                pending.TryRemove(reqId, out ignored);
            }
        }
    }
}
