using Microsoft.Win32;
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;

// No service or elevation. The watcher only reads the default connection.
// Each append requires a separate, freshly authorized request from Harbor.
static class MobileProxy {
    const string Settings = @"Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    const string Policy = @"Software\Policies\Microsoft\Internet Explorer\Control Panel";
    static readonly string Folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"CodexHandoff");
    const int PerConnection=75, Flags=1, ProxyServer=2, Bypass=3;
    [StructLayout(LayoutKind.Sequential)]
    struct Options { public int size; public IntPtr connection; public int count,error; public IntPtr option; }
    [StructLayout(LayoutKind.Sequential)]
    struct Option { public int code; public IntPtr value; }
    [DllImport("wininet.dll",EntryPoint="InternetQueryOptionW")]
    static extern bool Query(IntPtr h,int id,ref Options data,ref int length);
    [DllImport("wininet.dll",EntryPoint="InternetSetOptionW")]
    static extern bool Set(IntPtr h,int id,ref Options data,int length);
    [DllImport("wininet.dll",EntryPoint="InternetSetOptionW")]
    static extern bool Notify(IntPtr h,int id,IntPtr data,int length);
    [DllImport("kernel32.dll")]
    static extern IntPtr GlobalFree(IntPtr p);
    [DllImport("advapi32.dll")]
    static extern int RegNotifyChangeKeyValue(Microsoft.Win32.SafeHandles.SafeRegistryHandle key,bool subtree,
        int filter,Microsoft.Win32.SafeHandles.SafeWaitHandle signal,bool async);

    // In a 64-bit process the per-connection union fits in an IntPtr.
    static string OptionValue(int code,string write=null) {
        var list=new Options { size=Marshal.SizeOf(typeof(Options)),count=1 };
        list.option=Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Option)));
        IntPtr value=IntPtr.Zero;
        try {
            if(write!=null)value=Marshal.StringToHGlobalUni(write);
            Marshal.StructureToPtr(new Option{code=code,value=value},list.option,false);
            if(write!=null){
                if(code!=Bypass||!Set(IntPtr.Zero,PerConnection,ref list,list.size))throw new IOException();
                bool ok=Notify(IntPtr.Zero,95,IntPtr.Zero,0) & Notify(IntPtr.Zero,39,IntPtr.Zero,0) & Notify(IntPtr.Zero,37,IntPtr.Zero,0);
                return ok?"added":"refresh";
            }
            int length=list.size;
            if(!Query(IntPtr.Zero,PerConnection,ref list,ref length))throw new IOException();
            var raw=((Option)Marshal.PtrToStructure(list.option,typeof(Option))).value;
            if(code==Flags)return ((int)raw.ToInt64()).ToString();
            value=raw;
            return value==IntPtr.Zero?"":Marshal.PtrToStringUni(value);
        } finally {
            if(value!=IntPtr.Zero){if(write==null)GlobalFree(value);else Marshal.FreeHGlobal(value);}
            Marshal.FreeHGlobal(list.option);
        }
    }
    static bool Blocked(RegistryKey hive,string key,string name,int match) {
        using(var k=hive.OpenSubKey(key))return k!=null&&Object.Equals(k.GetValue(name),match);
    }
    static string Read(string rule,out string list,out string server) {
        list=server=null;
        if(Blocked(Registry.LocalMachine,@"Software\Policies\Microsoft\Windows\CurrentVersion\Internet Settings","ProxySettingsPerUser",0)||
           Blocked(Registry.LocalMachine,Policy,"Proxy",1)||Blocked(Registry.CurrentUser,Policy,"Proxy",1))return "policy";
        using(var k=Registry.CurrentUser.OpenSubKey(Settings)){
            if(k==null||!Object.Equals(k.GetValue("ProxyEnable"),1))return "off";
            // DIRECT + PROXY only. Never edit PAC or automatic discovery.
            if(OptionValue(Flags)!="3"||!String.IsNullOrEmpty(k.GetValue("AutoConfigURL") as string))return "auto";
            server=OptionValue(ProxyServer);
            list=OptionValue(Bypass);
            if(String.IsNullOrWhiteSpace(server)||server!=(k.GetValue("ProxyServer") as string)||
               list!=(k.GetValue("ProxyOverride","") as string))return "changed";
            foreach(string item in list.Split(';'))
                if(String.Equals(rule,item.Trim(),StringComparison.OrdinalIgnoreCase))return "present";
            return "missing";
        }
    }
    static string Inspect(string rule) {
        string list,server;
        try{return Read(rule,out list,out server);}catch{return "unavailable";}
    }
    static string Append(string rule,string revision) {
        if(!Regex.IsMatch(revision??"",@"\A[A-F0-9]{64}\z"))return "invalid";
        // Serialize windows, including RDP sessions, and prevent a settings
        // change or a concurrent disable from racing with the actual write.
        using(var file=new FileStream(Path.Combine(Folder,"mobile-proxy.json"),FileMode.Open,FileAccess.Read,FileShare.None))
        using(var sha=SHA256.Create()){
            if(file.Length>4096||BitConverter.ToString(sha.ComputeHash(file)).Replace("-","")!=revision)return "changed";
            string list,server,latest,current;
            string state=Read(rule,out list,out server);
            if(state!="missing")return state;
            string next=list+(list.Length==0||list.EndsWith(";")?"":";")+rule;
            var stamp=Path.Combine(Folder,"mobile-proxy.last");
            if(next.Length>32760)return "limit";
            if(File.Exists(stamp)&&(DateTime.UtcNow-File.GetLastWriteTimeUtc(stamp)).Duration()<TimeSpan.FromSeconds(30))return "cooldown";
            File.WriteAllText(stamp,"");
            if(Read(rule,out latest,out current)!="missing"||latest!=list||current!=server)return "changed";
            string result=OptionValue(Bypass,next);
            if(Read(rule,out latest,out current)!="present"||latest!=next||current!=server)return "changed";
            return result;
        }
    }
    static void Watch(string rule) {
        // One reader per Windows user. No config, proxy address or bypass
        // list travels back to the editor. EOF also handles a crashed parent.
        using(var owner=new FileStream(Path.Combine(Folder,"mobile-proxy.lock"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None))
        using(var k=Registry.CurrentUser.OpenSubKey(Settings))
        using(var change=new AutoResetEvent(false))
        using(var stop=new ManualResetEvent(false)){
            var input=new Thread(delegate(){
                try{Console.In.ReadToEnd();stop.Set();}catch{}
            });
            input.IsBackground=true;input.Start();
            bool armed=false;
            while(!stop.WaitOne(0)){
                if(!armed&&RegNotifyChangeKeyValue(k.Handle,true,4,change.SafeWaitHandle,true)!=0)throw new IOException();
                Console.Out.WriteLine(Inspect(rule));Console.Out.Flush();
                int signaled=WaitHandle.WaitAny(new WaitHandle[]{stop,change},60000);
                if(signaled==0)return;
                // A timeout leaves the existing registration armed.
                armed=signaled==WaitHandle.WaitTimeout;
                if(!armed&&stop.WaitOne(1200))return;
            }
        }
    }
    public static int Run(string mode) {
        if(IntPtr.Size!=8)return 1;
        string rule=Console.ReadLine()??"";
        if(rule.Length>267||!Regex.IsMatch(rule,@"\Ahttps://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}ts\.net:18443\z"))return 1;
        if(mode=="proxy-watch"){Watch(rule);return 0;}
        Console.Out.Write(mode=="proxy-add"?Append(rule,Console.ReadLine()):Inspect(rule));
        return 0;
    }
}
