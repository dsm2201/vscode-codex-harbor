// Same-user desktop endpoint. No program, arguments or script are accepted over the pipe.
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

internal static class HandoffDesktop
{
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out int pid);
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(int tid);
    [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr handle,int index,System.Text.StringBuilder text,int bytes,out int n);
    static string NameOf(IntPtr handle) {
        var text=new System.Text.StringBuilder(256);int n;
        if(!GetUserObjectInformation(handle,2,text,512,out n))return "";
        return text.ToString();
    }
    static bool IsShellDesktop(int session) {
        if(!String.Equals(NameOf(GetProcessWindowStation()),"WinSta0",StringComparison.OrdinalIgnoreCase)
            ||!String.Equals(NameOf(GetThreadDesktop(GetCurrentThreadId())),"Default",StringComparison.OrdinalIgnoreCase))return false;
        foreach(var p in Process.GetProcessesByName("explorer")){
            using(p) {try {if(p.SessionId==session&&!p.HasExited)return true;}catch(InvalidOperationException){}}
        }
        return false;
    }
    static string Codex(string user) {
        return Directory.EnumerateDirectories(Path.Combine(user,".vscode","extensions"),"openai.chatgpt-*")
            .Where(s=>Regex.IsMatch(Path.GetFileName(s),@"^openai\.chatgpt-\d+(\.\d+){1,3}(-win32-x64)?$"))
            .OrderByDescending(s=>new Version(Path.GetFileName(s).Split('-')[1]))
            .Select(s=>Path.Combine(s,"bin","windows-x86_64","codex.exe")).First(File.Exists);
    }

    // Codex waits for every JSON line. Flush short writes independently of the OS buffer.
    static async Task Input(Stream pipe,Stream stdin) {
        var buffer=new byte[32768];
        int count;
        while((count=await pipe.ReadAsync(buffer,0,buffer.Length))>0){
            await stdin.WriteAsync(buffer,0,count);
            await stdin.FlushAsync();
        }
    }

    static int Run(string[] args) {
        Guid key; int relay,session;
        if(args.Length!=4||!Guid.TryParseExact(args[0],"N",out key)||!int.TryParse(args[1],out relay)
             ||!int.TryParse(args[2],out session)||session<=0||session!=Process.GetCurrentProcess().SessionId
             ||!Environment.UserInteractive||WindowsIdentity.GetCurrent().User.Value!=args[3])return 2;
        using(var pipe=new NamedPipeClientStream(".","CodexHandoff-"+key.ToString("N"),PipeDirection.InOut,
              PipeOptions.Asynchronous,TokenImpersonationLevel.Identification)) {
            pipe.Connect(5000);
            int pid;
            if(!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid)||pid!=relay)return 3;
            var user=Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            var inputInfo=new BinaryReader(pipe);
            var expectedUser=inputInfo.ReadString();
            var expectedData=inputInfo.ReadString();
            var home=inputInfo.ReadString();
            var mode=inputInfo.ReadString();
            if(String.IsNullOrEmpty(user)||!String.Equals(expectedUser,user,StringComparison.OrdinalIgnoreCase)
                ||!String.Equals(expectedData,Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),StringComparison.OrdinalIgnoreCase)
                ||!IsShellDesktop(session)){
                pipe.WriteByte(2);pipe.Flush();return 6;
            }
            var start=new ProcessStartInfo(Codex(user),"app-server") {
                WorkingDirectory=user,UseShellExecute=false,CreateNoWindow=true,
                RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true
            };
            if(home.Length>0) {
                if(!Path.IsPathRooted(home)||home.StartsWith(@"\\")||!Directory.Exists(home))return 4;
                start.EnvironmentVariables["CODEX_HOME"]=home;
                var db=Path.Combine(user,".codex").Replace('\\','/');
                start.Arguments="-c \"sqlite_home=\\\""+db+"\\\"\" -c cli_auth_credentials_store=\\\"file\\\" app-server";
            }
            if(mode=="--desk") {
                var proxy=Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"..","lib","deskHost.js"));
                start.EnvironmentVariables["HANDOFF_CODEX"]=start.FileName;
                start.EnvironmentVariables["HANDOFF_SESSION"]=session.ToString();
                start.EnvironmentVariables["HANDOFF_PROFILE_HOME"]=home;
                start.EnvironmentVariables.Remove("NODE_OPTIONS");
                start.EnvironmentVariables.Remove("NODE_PATH");
                start.FileName=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe");
                start.Arguments="\""+proxy+"\"";
            } else if(mode=="--screen") {
                start.FileName=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"HandoffView.exe");
                start.Arguments="";
            } else if(mode!="")return 4;
            using(var child=Process.Start(start)) {
                if(child.SessionId!=session){child.Kill();return 5;}
                try {
                    pipe.WriteByte(1);
                    pipe.Flush();
                    var errors=child.StandardError.BaseStream.CopyToAsync(Stream.Null);
                    var output=child.StandardOutput.BaseStream.CopyToAsync(pipe);
                    var input=Input(pipe,child.StandardInput.BaseStream);
                    while(!child.WaitForExit(200)&&!input.IsCompleted&&!output.IsCompleted&&!errors.IsFaulted) {}
                } finally {
                    try { child.StandardInput.Close(); } catch(IOException) {}
                    if(!child.WaitForExit(2500))child.Kill();
                }
            }
        }
        return 0;
    }
    static int Main(string[] args) {
        try { return Run(args); }
        catch(Exception) { return 1; }
    }
}
