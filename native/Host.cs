using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

class Host {
    class Input {
        public string mode, proof;
        public Report report;
    }
    static JavaScriptSerializer json=new JavaScriptSerializer();
    static bool ReadExact(Stream stream, byte[] buffer, int count) {
        int offset = 0;
        while (offset < count) {
            int n = stream.Read(buffer, offset, count - offset);
            if (n <= 0) return false;
            offset += n;
        }
        return true;
    }
    internal static string ReadRawFrame(Stream stdin) {
        var header = new byte[4];
        if (!ReadExact(stdin, header, 4)) return null;
        int length = BitConverter.ToInt32(header, 0);
        if (length <= 0 || length > 2000000) throw new SyncError("消息长度异常");
        var bytes = new byte[length];
        if (!ReadExact(stdin, bytes, length)) throw new SyncError("消息不完整");
        return Encoding.UTF8.GetString(bytes);
    }
    internal static void WriteFrame(Stream stdout, object response) {
        var data = new JavaScriptSerializer().Serialize(response);
        var bytes = Encoding.UTF8.GetBytes(data);
        var header = BitConverter.GetBytes(bytes.Length);
        stdout.Write(header, 0, 4);
        stdout.Write(bytes, 0, bytes.Length);
        stdout.Flush();
    }
    static void Send(bool native, Stream stdout, object response) {
        if (native) {
            WriteFrame(stdout, response);
        } else {
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.WriteLine(json.Serialize(response));
        }
    }
    static int Main(string[] args) {
        bool native=args.Length>0 && HostConfig.IsAllowedOrigin(args[0]);
        var stdin = native ? Console.OpenStandardInput() : null;
        var stdout = native ? Console.OpenStandardOutput() : null;
        try {
            Input input;
            if(native) {
                var raw = ReadRawFrame(stdin);
                if (raw == null) throw new SyncError("消息不完整");
                input = json.Deserialize<Input>(raw);
            }
            else if((args.Length==2 && (args[0]=="--preview" || args[0]=="--index")) || (args.Length==3 && args[0]=="--sync"))
                input=new Input {mode=args[0].Substring(2),proof=args.Length>2?args[2]:null,
                    report=json.Deserialize<Report>(File.ReadAllText(args[1],Encoding.UTF8))};
            else throw new SyncError("用法：--preview 文件、--index 文件 或 --sync 文件 预览指纹");
            if (native && input != null && input.mode == "bridge") {
                Bridge.Run(stdin, stdout);
                return 0;
            }
            if(input==null || (input.mode!="preview" && input.mode!="sync" && input.mode!="auto" && input.mode!="index" && input.mode!="cleanup"))
                throw new SyncError("未知操作");
            var age=DateTime.UtcNow.Subtract(new DateTime(1970,1,1)).TotalMilliseconds-input.report.at;
            if((input.mode=="sync" || input.mode=="auto") && (age>3600000 || age< -60000))
                throw new SyncError("本轮作业已超过一小时或本机时钟异常，请立即刷新");
            using(var mutex=new Mutex(false,@"Local\THU.Homework.Todoist")) {
                try {
                    if(!mutex.WaitOne(0)) throw new SyncError("已有同步在运行，请稍后重试");
                } catch(AbandonedMutexException) {}
                try {
                    if(input.mode=="index") {
                        Send(native,stdout,new {mode="index",indexed=LinkIndex.Update(input.report,null)});
                    } else {
                        using(var api=new Todoist(HostConfig.RequireProjectId()))
                            Send(native,stdout,input.mode=="cleanup"?Sync.Cleanup(api,input.report):Sync.Run(api,input.report,input.mode,input.proof));
                    }
                } finally {mutex.ReleaseMutex();}
            }
            return 0;
        } catch(Exception e) {
            Send(native,stdout,new {error=e is SyncError?e.Message:"无法解析输入或 Todoist 数据，请检查格式"});
            return 1;
        }
    }
}
