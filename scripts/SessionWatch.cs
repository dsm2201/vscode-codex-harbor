// Read-only WTS snapshots. Reuse the relay's exact Windows user and
// session selection. No command, user name, PID or path is accepted on stdin.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

internal static partial class HandoffRelay
{
    const int ClientProtocol=16, SessionInfoEx=25;
    static string ProtocolOf(int session) {
        IntPtr data; int size;
        if(!Query(IntPtr.Zero,session,ClientProtocol,out data,out size))return "other";
        try {
            int value=size>=2?Marshal.ReadInt16(data):-1;
            return value==0?"console":value==2?"rdp":"other";
        } finally { WTSFreeMemory(data); }
    }

    static bool HasShell(int session) {
        bool found=false;
        foreach(var p in Process.GetProcessesByName("explorer")){
            using(p) {try {if(p.SessionId==session&&!p.HasExited)found=true;}catch(InvalidOperationException){}}
        }
        return found;
    }

    static string Snapshot(string user, int localId) {
        const string unknown="unknown 0 other";
        int id=localId!=0?localId:SessionFor(user);
        if(id==0)return "signedOut 0 other";
        if(id<0)return "ambiguous 0 other";
        IntPtr data; int size;
        if(!Query(IntPtr.Zero,id,SessionInfoEx,out data,out size))return unknown;
        int state,flag;
        try {
            // WTSINFOEXW.Level + padding, then WTSINFOEX_LEVEL1_W on x64.
            // Verify level, length, session ID and owner before interpreting flags.
            if(IntPtr.Size!=8||size<20||Marshal.ReadInt32(data,0)!=1||Marshal.ReadInt32(data,8)!=id)return unknown;
            state=Marshal.ReadInt32(data,12);
            flag=Marshal.ReadInt32(data,16);
        } finally { WTSFreeMemory(data); }
        if(!String.Equals(Read(id,7)+"\\"+Read(id,5),user,StringComparison.OrdinalIgnoreCase))return unknown;
        if(state==4)return (flag==0?"disconnectedLocked ":"disconnected ")+id+" other";
        if(state!=0||(flag!=0&&flag!=1))return unknown;
        string status=flag==0?"locked":HasShell(id)?"ready":"noShell";
        return status+" "+id+" "+ProtocolOf(id);
    }

    static int Watch(WindowsIdentity user,bool local) {
        int id=local?Process.GetCurrentProcess().SessionId:0;
        if(local&&id<=0)return 2;
        using(var stdin=new FileStream(new SafeFileHandle(GetStdHandle(-10),false),FileAccess.Read,1,false)){
            Console.WriteLine("HANDOFF_SESSION_V1");
            Console.Out.Flush();
            // The parent requests a new observation with one byte. Closing SSH,
            // a malformed request, or 45 s without a poll ends this process.
            while(true){
                var read=Task.Run(()=>stdin.ReadByte());
                if(!read.Wait(45000)||read.Result!=63)return 0;
                string sample;
                try {sample=Snapshot(user.Name,id);}catch(Exception){sample="unknown 0 other";}
                Console.WriteLine("HDS1 "+sample);
                Console.Out.Flush();
            }
        }
    }
}
