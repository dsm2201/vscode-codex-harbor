// SSH side. One short-lived, triggerless task per app-server connection.
// The desktop and the login must both belong to the authenticated Windows user.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

internal static partial class HandoffRelay
{
    [StructLayout(LayoutKind.Sequential)]
    struct Session { public int Id; public IntPtr Station; public int State; }
    [DllImport("wtsapi32.dll", EntryPoint="WTSEnumerateSessionsW")]
    static extern bool ListSessions(IntPtr server, int reserved, int version, out IntPtr list, out int count);
    [DllImport("wtsapi32.dll", EntryPoint="WTSQuerySessionInformationW")]
    static extern bool Query(IntPtr server, int id, int field, out IntPtr text, out int bytes);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr ptr);
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeClientSessionId(SafePipeHandle pipe, out int session);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int nStdHandle);

    // The .NET Framework Console input wait can block on an sshd pipe after the
    // first packet. Read the redirected file handle directly, with no console polling.
    static void Copy(Stream from, Stream to) {
        var buffer=new byte[32768];
        int n;
        while((n=from.Read(buffer,0,buffer.Length))>0) {
            to.Write(buffer,0,n);
            to.Flush();
        }
    }

    static string Read(int id, int field) {
        IntPtr text; int bytes;
        if(!Query(IntPtr.Zero,id,field,out text,out bytes)) return "";
        try { return Marshal.PtrToStringUni(text) ?? ""; }
        finally { WTSFreeMemory(text); }
    }

    static int SessionFor(string user) {
        IntPtr list; int count;
        if(!ListSessions(IntPtr.Zero,0,1,out list,out count)) throw new IOException();
        var active=new List<int>();
        var disconnected=new List<int>();
        try {
            for(int i=0;i<count;i++) {
                var s=(Session)Marshal.PtrToStructure(IntPtr.Add(list,i*Marshal.SizeOf(typeof(Session))),typeof(Session));
                // WTSActive and WTSDisconnected. Never choose a different logged-in user.
                if(s.Id<=0 || (s.State!=0 && s.State!=4))continue;
                if(!String.Equals(Read(s.Id,7)+"\\"+Read(s.Id,5),user,StringComparison.OrdinalIgnoreCase))continue;
                (s.State==0?active:disconnected).Add(s.Id);
            }
        } finally { WTSFreeMemory(list); }
        var candidates=active.Count>0?active:disconnected;
        if(candidates.Count!=1) return candidates.Count==0?0:-1;
        return candidates[0];
    }

    static void Launch(NamedPipeServerStream pipe, WindowsIdentity user, int session, string key) {
        var worker=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"HandoffDesktop.exe");
        if(!File.Exists(worker))throw new FileNotFoundException();
        dynamic scheduler=Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
        scheduler.Connect();
        dynamic folder=scheduler.GetFolder("\\");
        dynamic task=scheduler.NewTask(0);
        const int interactive=3, create=2, useSession=4;
        task.RegistrationInfo.Description="Codex Handoff · one interactive Codex connection";
        task.Principal.UserId=user.Name;
        task.Principal.LogonType=interactive;
        task.Principal.RunLevel=0;
        task.Settings.AllowDemandStart=true;
        task.Settings.DisallowStartIfOnBatteries=false;
        task.Settings.StopIfGoingOnBatteries=false;
        task.Settings.ExecutionTimeLimit="PT0S";
        dynamic action=task.Actions.Create(0);
        action.Path=worker;
        action.WorkingDirectory=AppDomain.CurrentDomain.BaseDirectory;
        action.Arguments=key+" "+Process.GetCurrentProcess().Id+" "+session+" "+user.User.Value;
        var name="Codex Handoff "+key;
        dynamic registration=folder.RegisterTaskDefinition(name,task,create,user.Name,null,interactive,null);
        try {
            var waiting=pipe.BeginWaitForConnection(null,null);
            registration.RunEx(null,useSession,session,user.Name);
            if(!waiting.AsyncWaitHandle.WaitOne(9000))throw new TimeoutException();
            pipe.EndWaitForConnection(waiting);
            int client;
            if(!GetNamedPipeClientSessionId(pipe.SafePipeHandle,out client)||client!=session)throw new UnauthorizedAccessException();
        } finally {
            // The registration is unnecessary as soon as the worker connects.
            folder.DeleteTask(name,0);
        }
    }

    static int Run(WindowsIdentity user,string mode) {
        int session=SessionFor(user.Name);
        if(session<=0) {
            Console.Error.WriteLine(session==0?"HANDOFF_DESKTOP_LOGIN":"HANDOFF_DESKTOP_MULTIPLE");
            return 2;
        }
        var key=Guid.NewGuid().ToString("N");
        var acl=new PipeSecurity();
        acl.SetAccessRuleProtection(true,false);
        acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid,null),PipeAccessRights.FullControl,AccessControlType.Deny));
        acl.AddAccessRule(new PipeAccessRule(user.User,PipeAccessRights.FullControl,AccessControlType.Allow));
        using(var pipe=new NamedPipeServerStream("CodexHandoff-"+key,PipeDirection.InOut,1,
                PipeTransmissionMode.Byte,PipeOptions.Asynchronous,65536,65536,acl)) {
            Launch(pipe,user,session,key);
            var writer=new BinaryWriter(pipe);
            writer.Write(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
            writer.Write(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData));
            writer.Write(Environment.GetEnvironmentVariable("HANDOFF_PROFILE_HOME")??"");
            writer.Write(mode);
            writer.Flush();
            byte[] ready=new byte[1];
            var ack=pipe.ReadAsync(ready,0,1);
            if(!ack.Wait(4000)||ack.Result!=1)throw new IOException();
            if(ready[0]==2) {Console.Error.WriteLine("HANDOFF_DESKTOP_PROFILE");return 2;}
            if(ready[0]!=1)throw new IOException();
            Console.Error.WriteLine("HANDOFF_DESKTOP_READY="+session);
            // EOF in either direction ends this connection. Never resend a request.
            var stdin=new FileStream(new SafeFileHandle(GetStdHandle(-10),false),FileAccess.Read,1,false);
            var input=Task.Factory.StartNew(()=>Copy(stdin,pipe),TaskCreationOptions.LongRunning);
            var output=Task.Factory.StartNew(()=>Copy(pipe,Console.OpenStandardOutput()),TaskCreationOptions.LongRunning);
            Task.WaitAny(input,output);
        }
        return 0;
    }
    static int Main(string[] args) {
        try {
            using(var user=WindowsIdentity.GetCurrent()) {
                // Card-based access always runs this fixed executable. Only the exact
                // status token can select its read-only branch. Never evaluate SSH input.
                if(args.Length==1&&args[0]=="--watch-local")return Watch(user,true);
                if((args.Length==1&&args[0]=="--watch")||
                    (args.Length==0&&Environment.GetEnvironmentVariable("SSH_ORIGINAL_COMMAND")=="handoff-session-v1"))
                    return Watch(user,false);
                string mode="";
                if(args.Length==1&&(args[0]=="--desk"||args[0]=="--screen")&&
                    String.IsNullOrEmpty(Environment.GetEnvironmentVariable("SSH_ORIGINAL_COMMAND")))mode=args[0];
                else if(args.Length!=0)return 2;
                Console.Error.WriteLine("HANDOFF_SESSION_CAPABLE=1");
                return Run(user,mode);
            }
        }
        catch(Exception ex) {
            Console.Error.WriteLine("HANDOFF_DESKTOP_FAILED "+ex.GetType().Name+" "+ex.HResult.ToString("X"));
            return 1;
        }
    }
}
