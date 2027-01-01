using System;
using System.IO;
using System.Windows.Forms;
using System.Drawing;
using System.Security.Cryptography;
using System.Diagnostics;
using System.Text;
using System.Threading;

// Per-user application. No elevation, Windows service, public port or
// management listener. Only the installed worker next to this tray can run.
class HarborTray : ApplicationContext {
    static readonly string assets = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string edition = Directory.GetParent(assets.TrimEnd('\\')).FullName;
    static readonly string mobile = Directory.GetParent(edition).FullName;
    static readonly string marker = Path.Combine(mobile, "background.json");
    static readonly string ticket = Path.Combine(mobile, "exit.json");
    static readonly string sleeping = Path.Combine(mobile, "until-start.json");
    static readonly string startup = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Codex Harbor Mobile.lnk");
    static readonly string exe = Application.ExecutablePath;
    readonly NotifyIcon icon = new NotifyIcon();
    readonly System.Windows.Forms.Timer tick = new System.Windows.Forms.Timer();
    readonly Process worker;
    bool stopping;
    int waits;
    static void Shortcut(bool install) {
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link=shell.CreateShortcut(startup);
        if(File.Exists(startup)) {
            string target=link.TargetPath;
            if(!String.Equals(Path.GetFileName(target),"HarborTray.exe",StringComparison.OrdinalIgnoreCase)||
                !Path.GetFullPath(target).StartsWith(mobile+"\\dsm2201.codex-handoff-",StringComparison.OrdinalIgnoreCase))
                throw new IOException();
        }
        if(!install){File.Delete(startup);return;}
        link.TargetPath=exe;
        link.WorkingDirectory=assets;
        link.Arguments="";
        link.Description="Codex Harbor · мобильный доступ через Tailscale";
        link.Save();
    }
    // A window reload, another editor window or an RDP disconnect
    // keeps the editor's main process alive.
    static bool Offer(string[] args) {
        int pid; Guid nonce, current;
        if(!Int32.TryParse(args[1],out pid)||pid<1||!Guid.TryParseExact(args[2],"D",out nonce))return false;
        bool running=args[3]!="-";
        if(running&&!Guid.TryParseExact(args[3],"D",out current))return false;
        var snapshot=File.ReadAllText(ticket);
        if(!snapshot.Contains("\"offer\": \""+nonce.ToString("D")+"\""))return false;
        var previous=running?File.ReadAllText(marker):null;
        if(running&&!previous.Contains("\"id\": \""+args[3]+"\""))return false;
        Func<bool> valid=()=>!File.Exists(Path.Combine(mobile,"stopped"))&&File.Exists(ticket)&&
            File.ReadAllText(ticket)==snapshot&&File.Exists(marker)==running&&(!running||File.ReadAllText(marker)==previous);
        if(!valid())return false;
        using(var editor=Process.GetProcessById(pid)){
            if(editor.SessionId!=Process.GetCurrentProcess().SessionId||
               (editor.ProcessName!="Code"&&editor.ProcessName!="Code - Insiders"))return false;
            while(!editor.WaitForExit(2500))if(!valid())return false;
        }
        if(!valid()||!Environment.UserInteractive)return false;
        var detail="Доверенные устройства в Tailscale смогут открывать чаты, управлять задачами и видеть экран. В трее появится значок Harbor.\n\n"+
            "Если выбрать «Нет», вход с телефона станет недоступен до следующего запуска Harbor."+
            (running&&previous.Contains("\"startup\": true")?" Автозапуск при входе в Windows сохранится.":"");
        var answer=MessageBox.Show("Оставить Harbor работать в фоне?\n\n"+detail,"Codex Harbor",
            MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2);
        if(!valid())return false;
        if(!running&&answer==DialogResult.Yes){
            File.Move(ticket,marker);
            return true;
        }
        File.Delete(ticket);
        if(running&&answer==DialogResult.No&&File.Exists(marker)&&File.ReadAllText(marker)==previous){
            if(previous.Contains("\"startup\": true"))File.Move(marker,sleeping);
            else File.Delete(marker);
        }
        return false;
    }
    HarborTray() {
        var node=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe");
        var launch=new ProcessStartInfo(node,"\""+Path.Combine(edition,"lib","standalone.js")+"\""){
            WorkingDirectory=edition, UseShellExecute=false, CreateNoWindow=true, RedirectStandardInput=true,
            RedirectStandardOutput=true
        };
        foreach(string name in new System.Collections.ArrayList(launch.EnvironmentVariables.Keys))
            if(name.StartsWith("NODE_",StringComparison.OrdinalIgnoreCase)||name.StartsWith("CODEX_",StringComparison.OrdinalIgnoreCase)||
                name.StartsWith("HANDOFF_",StringComparison.OrdinalIgnoreCase)||name=="ELECTRON_RUN_AS_NODE")
                launch.EnvironmentVariables.Remove(name);
        using(var logo=new Bitmap(Path.Combine(assets,"harbor.png")))
        using(var small=new Bitmap(logo,32,32))icon.Icon=Icon.FromHandle(small.GetHicon());
        icon.Text="Codex Harbor · подключение";
        var menu=new ContextMenuStrip();
        menu.Items.Add(new ToolStripMenuItem("Codex Harbor · Tailscale"){Enabled=false});
        menu.Items.Add("Отключить фоновый доступ",null,delegate {
            if(stopping||MessageBox.Show("Отключить фон и автозапуск Harbor? Открытые чаты сохранятся.",
                "Codex Harbor",MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes)return;
            try {
                File.WriteAllText(Path.Combine(mobile,"stopped"),"1");
                File.Delete(marker);
                stopping=true;
                Shortcut(false);
            } catch {MessageBox.Show("Проверьте доступ и автозапуск в настройках Harbor.");}
        });
        icon.ContextMenuStrip=menu;
        icon.Visible=true;
        worker=Process.Start(launch);
        worker.OutputDataReceived+=delegate(object sender,DataReceivedEventArgs e) {
            if(e.Data=="online"||e.Data=="waiting")try {
                icon.Text=e.Data=="online"?"Codex Harbor · подключён":"Codex Harbor · ожидание";
            } catch {}
        };
        worker.BeginOutputReadLine();
        tick.Interval=500;
        tick.Tick+=delegate {
            if(worker.HasExited){tick.Stop();ExitThread();}
            else if(stopping&&++waits==30)worker.StandardInput.Close();
        };
        tick.Start();
    }
    protected override void ExitThreadCore() {
        icon.Visible=false;icon.Dispose();tick.Dispose();worker.Dispose();
        base.ExitThreadCore();
    }
    [STAThread] static int Main(string[] args) {
        try {
            if(args.Length==1&&args[0]!="replace") {
                if(args[0]=="proxy-watch"||args[0]=="proxy-check"||args[0]=="proxy-add")
                    return MobileProxy.Run(args[0]);
                if(args[0]=="seal"||args[0]=="open"){
                    var input=Convert.FromBase64String(Console.In.ReadToEnd());
                    var bytes=args[0]=="seal"?ProtectedData.Protect(input,null,DataProtectionScope.CurrentUser):
                        ProtectedData.Unprotect(input,null,DataProtectionScope.CurrentUser);
                    Console.Out.Write(Convert.ToBase64String(bytes));return 0;
                }
                if(args[0]=="startup"||args[0]=="manual"){Shortcut(args[0]=="startup");return 0;}
                return 1;
            }
            if(args.Length==2&&args[0]=="approve"){
                var ok=MessageBox.Show("Доверять устройству «"+args[1]+"» в Tailscale? Оно получит доступ к чатам, файлам обмена, экрану и управлению задачами Codex.",
                    "Codex Harbor",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2);
                return ok==DialogResult.Yes?0:1;
            }
            bool replacing=args.Length==1&&args[0]=="replace";
            if(args.Length==4&&args[0]=="offer"){
                if(!Offer(args))return 0;
            }else if(args.Length!=0&&!replacing)return 1;
            if(args.Length==0&&!File.Exists(marker)&&File.Exists(sleeping)&&!File.Exists(Path.Combine(mobile,"stopped")))
                File.Move(sleeping,marker);
            if(!File.Exists(marker))return 1;
            using(var mutex=new Mutex(false,@"Local\CodexHarborMobileTray")) {
                try{if(!mutex.WaitOne(replacing?20000:0))return 0;}catch(AbandonedMutexException){}
                Application.EnableVisualStyles();
                Application.Run(new HarborTray());
                mutex.ReleaseMutex();
            }
            return 0;
        }catch{return 1;}
    }
}
