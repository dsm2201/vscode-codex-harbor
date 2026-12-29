// WindowDock peer mode runs only inside the matching interactive RDP session.
using System;
using System.IO;
using System.Linq;
using System.Drawing;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using System.Diagnostics;
using System.Runtime.InteropServices;
partial class Dock {
 static bool HarborTitle(string title){
  return title.StartsWith("Codex Harbor ·",StringComparison.Ordinal)||title.StartsWith("Handoff Desk",StringComparison.Ordinal);
 }
 static bool HarborWindow(IntPtr h){return HarborTitle(Title(h));}
 static string WorkspaceFile(){
  return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),@"Code\User\globalStorage\dsm2201.codex-handoff\Handoff Desk.code-workspace");
 }
 // On a cold start avoid briefly showing the old title before extensions load.
 // This digest covers the entire unmodified generated workspace (deskLayout.js).
 // Custom workspaces and live editors are left to VS Code's settings API.
 static void UpgradeTemplate(string file){
  var info=new FileInfo(file);
  if(!info.Exists||info.Length!=599||(info.Attributes&FileAttributes.ReparsePoint)!=0)return;
  var backup=file+".before-harbor";
  if(File.Exists(backup))return;
  var data=File.ReadAllBytes(file);
  using(var hash=System.Security.Cryptography.SHA256.Create()){
   if(BitConverter.ToString(hash.ComputeHash(data)).Replace("-","")!="51CDE7A35710EF63193FECFD00E0C0083F3ACB1C518DB3012F92D165A9ADB191")return;
  }
  var temp=file+"."+Guid.NewGuid().ToString("N")+".tmp";
  try{
   File.WriteAllText(temp,Encoding.UTF8.GetString(data).Replace("Handoff Desk","Codex Harbor"),new UTF8Encoding(false));
   if(data.SequenceEqual(File.ReadAllBytes(file)))File.Replace(temp,file,backup);
  }finally{if(File.Exists(temp))File.Delete(temp);}
 }
 static void PrepareTitle(){
  try{
   if(!Process.GetProcessesByName("Code").Any())UpgradeTemplate(WorkspaceFile());
  }catch(Exception e){Log("title "+e.GetType().Name);}
 }
 [DllImport("wtsapi32.dll",CharSet=CharSet.Unicode)] static extern bool WTSQuerySessionInformation(IntPtr server,int session,int key,out IntPtr data,out int bytes);
 [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr data);
 static bool Client(string expected){
  if(!SystemInformation.TerminalServerSession||String.IsNullOrEmpty(expected))return false;
  IntPtr data;int bytes;
  if(!WTSQuerySessionInformation(IntPtr.Zero,-1,10,out data,out bytes))return false;
  try{return String.Equals(expected,Marshal.PtrToStringUni(data),StringComparison.OrdinalIgnoreCase);}
  finally{WTSFreeMemory(data);}
 }
 static IntPtr Editor(){
  var id=Process.GetCurrentProcess().SessionId;
  foreach(var p in Process.GetProcessesByName("Code"))using(p){
   try{if(p.SessionId==id){var h=Find(p.Id,true);if(h!=IntPtr.Zero)return h;}}catch(InvalidOperationException){}
  }
  return IntPtr.Zero;
 }
 static bool ValidLaunch(string value){return value!=null&&System.Text.RegularExpressions.Regex.IsMatch(value,@"^[a-f0-9]{32}\z");}
 static int Guest(string[] a){
  if((a.Length!=6&&a.Length!=7)||!Client(a[1]))return 21;
  if(a.Length==7&&!ValidLaunch(a[6]))return 22;
  int[] n=new int[4];
  for(int j=0;j<4;j++)if(!int.TryParse(a[j+2],out n[j])||n[j]<0||n[j]>32768)return 22;
  var target=Rectangle.Intersect(new Rectangle(n[0],n[1],n[2],n[3]),Screen.PrimaryScreen.WorkingArea);
  if(target.Width<380||target.Height<250)return 23;
  if(a.Length==7){
   var signal=Path.Combine(dir,"show-chats.id");
   if(!File.Exists(signal)||File.ReadAllText(signal).Trim()!=a[6])File.WriteAllText(signal,a[6],Encoding.ASCII);
  }
  var h=Editor();
  if(h==IntPtr.Zero){
   string workspace=WorkspaceFile();
   var exe=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),@"Programs\Microsoft VS Code\Code.exe");
   if(!File.Exists(exe))exe=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),@"Microsoft VS Code\Code.exe");
   if(!File.Exists(workspace)||!File.Exists(exe))return 24;
   if(!Client(a[1]))return 21;
   PrepareTitle();
   Process.Start(new ProcessStartInfo(exe,"--new-window \""+workspace+"\""){UseShellExecute=false});
   for(int j=0;j<100&&h==IntPtr.Zero;j++){Thread.Sleep(250);h=Editor();}
   if(h==IntPtr.Zero)return 25;
  }
  int pid=PID(h);
  if(IsZoomed(h)||IsIconic(h)){ShowWindowAsync(h,9);Thread.Sleep(350);}
  for(int j=0;j<5;j++){
   if(!Client(a[1])||PID(h)!=pid||!HarborWindow(h))return 26;
   var r=Box(h);var raw=Box(h,false);
   if(j>0&&Near(r,target)){Log("guest "+r);return 0;}
   SetWindowPos(h,IntPtr.Zero,target.X+raw.X-r.X,target.Y+raw.Y-r.Y,target.Width+raw.Width-r.Width,target.Height+raw.Height-r.Height,0x4000);
   Thread.Sleep(260);
  }
  Log("guest actual "+Box(h)+" expected "+target);return 27;
 }
 static bool ValidPeer(string s){return !String.IsNullOrEmpty(s)&&!s.Equals("localhost",StringComparison.OrdinalIgnoreCase)&&System.Text.RegularExpressions.Regex.IsMatch(s,@"^[A-Za-z0-9][A-Za-z0-9_-]{0,23}\z");}
 static int Request(string peer,Rectangle r,string launch){
  if(!ValidPeer(peer)||SystemInformation.TerminalServerSession)return 30;
  string alias;
  try{alias=File.ReadAllText(Path.Combine(dir,"ssh-"+peer+".txt")).Trim();}catch{return 30;}
  if(!System.Text.RegularExpressions.Regex.IsMatch(alias,@"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}\z"))return 30;
  string host=Environment.MachineName;
  if(!System.Text.RegularExpressions.Regex.IsMatch(host,@"^[a-zA-Z0-9._-]{1,63}$"))return 31;
  string cmd=@"& (Join-Path $env:LOCALAPPDATA 'CodexHandoff\WindowDock\Fit-Desk.ps1') "+host+" "+r.X+" "+r.Y+" "+r.Width+" "+r.Height;
  if(ValidLaunch(launch))cmd+=" -LaunchId "+launch;
  var ssh=Path.Combine(Environment.SystemDirectory,@"OpenSSH\ssh.exe");
  var opts=new ProcessStartInfo(ssh,"-T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=5 "+alias+" powershell.exe -NoProfile -NonInteractive -EncodedCommand "+Convert.ToBase64String(Encoding.Unicode.GetBytes(cmd))){
    UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardError=true,RedirectStandardOutput=true
  };
  using(var p=Process.Start(opts)){
   p.StandardInput.Close();p.BeginErrorReadLine();p.BeginOutputReadLine();
   if(!p.WaitForExit(48000)){p.Kill();return 32;}
   return p.ExitCode;
  }
 }
 readonly Rectangle[] applied=new Rectangle[3],pendingSize=new Rectangle[3];
 readonly DateTime[] fitAt=new DateTime[3];
 readonly bool[] busyFit=new bool[3];
 readonly int[] attempts=new int[3];
 string launchId;
 readonly string[] delivered=new string[3];
 int checkLaunch;
 void ReadLaunch(){
  if(checkLaunch++%4!=0)return;
  try{
   var file=Path.Combine(dir,"launch.id");
   var info=new FileInfo(file);
   if(!info.Exists||info.Length>40||DateTime.UtcNow-info.LastWriteTimeUtc>TimeSpan.FromMinutes(3))return;
   var id=File.ReadAllText(file).Trim();
   if(id==launchId||!ValidLaunch(id))return;
   launchId=id;ResetFit();
  }catch(IOException){}catch(UnauthorizedAccessException){}
 }
 readonly System.Collections.Concurrent.ConcurrentQueue<Tuple<int,Rectangle,int,string>> fitted=new System.Collections.Concurrent.ConcurrentQueue<Tuple<int,Rectangle,int,string>>();
 void ResetFit(){for(int i=1;i<=2;i++){applied[i]=pendingSize[i]=Rectangle.Empty;attempts[i]=0;}}
 void FitTick(){
  ReadLaunch();
  Tuple<int,Rectangle,int,string> result;
  while(fitted.TryDequeue(out result)){
   int j=result.Item1;busyFit[j]=false;
   if(result.Item4!=launchId)continue;
   Log("fit "+labels[j]+" "+result.Item2+" code "+result.Item3);
   if(result.Item3==0){applied[j]=result.Item2;attempts[j]=0;delivered[j]=launchId;}
   else if(++attempts[j]>=3){
    tray.ShowBalloonTip(5000,"Handoff · "+labels[j],"Не удалось открыть Desk. Проверь вход в RDP и SSH. Повтори через меню в трее.",ToolTipIcon.Warning);
   }else fitAt[j]=DateTime.UtcNow.AddSeconds(4);
  }
  if(dragging>=0)return;
  for(int j=1;j<=2;j++){
   int i=j;
   if(free[i]||busyFit[i]||settle[i]>0||scrollWait[i]>0||attempts[i]>=3)continue;
   var child=Surface(win[i]);if(child==IntPtr.Zero)continue;
   var x=Scroll(child,0);var y=Scroll(child,1);
   if(x.page<380||y.page<250||x.max<500||y.max<300)continue;
   var r=new Rectangle(x.pos,y.pos,Math.Min(x.page,x.max+1),Math.Min(y.page,y.max+1));
   // Ignore scrolling and pure moves. Resize after the shared border settles.
   if(r.Size==applied[i].Size){pendingSize[i]=Rectangle.Empty;continue;}
   if(pendingSize[i]!=r){pendingSize[i]=r;fitAt[i]=DateTime.UtcNow.AddMilliseconds(800);continue;}
   if(DateTime.UtcNow<fitAt[i])continue;
   busyFit[i]=true;
   var generation=launchId;
   var signal=delivered[i]==generation?null:generation;
   ThreadPool.QueueUserWorkItem(delegate{
    int code=33;
    try{code=Request(labels[i],r,signal);}catch(Exception e){Log("request "+e.GetType().Name);}
    fitted.Enqueue(Tuple.Create(i,r,code,generation));
   });
  }
 }
}
