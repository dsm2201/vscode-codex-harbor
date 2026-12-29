using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Drawing;
using System.Windows.Forms;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Management;
using System.Threading;
partial class Dock {
 [StructLayout(LayoutKind.Sequential)] public struct R{public int l,t,r,b;public Rectangle Box{get{return Rectangle.FromLTRB(l,t,r,b);}}}
 [StructLayout(LayoutKind.Sequential)] public struct SI {public int size,mask,min,max,page,pos,track;}
 delegate bool CB(IntPtr h,IntPtr p);
 [DllImport("user32.dll")] static extern bool EnumWindows(CB cb,IntPtr p);
 [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr w,CB cb,IntPtr p);
 [DllImport("user32.dll")] static extern bool GetScrollInfo(IntPtr w,int bar,ref SI s);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
 [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr w);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
 [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr w,StringBuilder name,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr w,StringBuilder name,int n);
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out R r);
 [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int id,out R r,int size);
 [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr c);
 static string Kind(IntPtr w){var b=new StringBuilder(160);GetClassName(w,b,160);return b.ToString();}
 static string Title(IntPtr w){var b=new StringBuilder(512);GetWindowText(w,b,512);return b.ToString();}
 static int PID(IntPtr w){int pid;GetWindowThreadProcessId(w,out pid);return pid;}
 static Rectangle Box(IntPtr w,bool visible=true){R r;if(!visible||DwmGetWindowAttribute(w,9,out r,16)!=0)GetWindowRect(w,out r);return r.Box;}
 static SI Scroll(IntPtr h,int bar){SI s=new SI{size=28,mask=23};GetScrollInfo(h,bar,ref s);return s;}

 [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w,IntPtr z,int x,int y,int width,int height,int flags);
 [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr w,int n);
 [DllImport("user32.dll")] static extern bool PostMessage(IntPtr w,int msg,IntPtr a,IntPtr b);
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 delegate void EventProc(IntPtr hook,uint ev,IntPtr h,int obj,int child,uint tid,uint time);
 [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint start,uint end,IntPtr dll,EventProc fn,uint pid,uint tid,uint flags);
 [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
 [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h,int id,int mods,int key);
 [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h,int id);
 static readonly string dir=AppDomain.CurrentDomain.BaseDirectory;
 static string FileAt(string name){return Path.Combine(dir,name);}
 static void Log(string text){try{File.AppendAllText(FileAt("dock.log"),DateTime.Now.ToString("s")+" "+text+Environment.NewLine);}catch{}}
 [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h,int index);
 static bool Near(Rectangle a, Rectangle b){
  return Math.Abs(a.X-b.X)<=1&&Math.Abs(a.Y-b.Y)<=1&&Math.Abs(a.Right-b.Right)<=1&&Math.Abs(a.Bottom-b.Bottom)<=1;
 }
 class Layout{
  public Rectangle outer;
  public int first,second;
  public Rectangle At(int i){return Rectangle.FromLTRB(i==0?outer.Left:i==1?first:second,outer.Top,i==0?first:i==1?second:outer.Right,outer.Bottom);}
  public Layout(Rectangle area){outer=area;first=area.Left+area.Width/3;second=area.Left+area.Width*2/3;}
  public Layout Copy(){return (Layout)MemberwiseClone();}
  public bool Valid(int min){return outer.Height>=300&&At(0).Width>=min&&At(1).Width>=min&&At(2).Width>=min;}
  public Layout Drag(int i,Rectangle r,int min){
   var b=At(i);var n=Copy();
   if(r.Width==b.Width&&r.Height==b.Height){
    int dx=r.X-b.X;n.outer.Offset(dx,r.Y-b.Y);n.first+=dx;n.second+=dx;
   }else{
    int left=outer.Left,right=outer.Right;
    if(i==0){left=r.Left;n.first=r.Right;}
    if(i==1){n.first=r.Left;n.second=r.Right;}
    if(i==2){n.second=r.Left;right=r.Right;}
    n.outer=Rectangle.FromLTRB(left,r.Top,right,r.Bottom);
   }
   return n.Valid(min)?n:this;
  }
 }
 readonly IntPtr[] win=new IntPtr[3];
 readonly int[] ids=new int[3];
 readonly int[,] scroll=new int[3,2];
 readonly int[] settle=new int[3], scrollWait=new int[3];
 readonly bool[] free=new bool[3];
 readonly string[] labels={"VS Code","PC-A","PC-B"};
 readonly System.Windows.Forms.Timer tick=new System.Windows.Forms.Timer{Interval=45};
 readonly NotifyIcon tray=new NotifyIcon();
 Layout layout,start;
 int dragging=-1,minimum,cycle;
 Rectangle area;
 IntPtr hook;
 EventProc callback;
 bool dirty;
 DateTime lastChange;
 string state=FileAt("positions.txt");
 static IntPtr Surface(IntPtr h){
  IntPtr result=IntPtr.Zero;
  EnumChildWindows(h,(j,z)=>{if(Kind(j)=="UIMainClass"){result=j;return false;}return true;},IntPtr.Zero);
  return result;
 }
 void Remember(int i){
  if(i==0||free[i]||scrollWait[i]>0||!Near(Box(win[i]),layout.At(i)))return;
  var child=Surface(win[i]);if(child==IntPtr.Zero)return;
  for(int axis=0;axis<2;axis++){
   var info=Scroll(child,axis);
   if(info.max>100&&info.page>0&&info.page<=info.max&&scroll[i,axis]!=info.pos){scroll[i,axis]=info.pos;Changed();}
  }
 }
 void ScrollBack(int i){
  if(i==0)return;
  var child=Surface(win[i]);if(child==IntPtr.Zero)return;
  for(int axis=0;axis<2;axis++){
   var info=Scroll(child,axis);if(info.max<100||info.page<=0)continue;
   int target=Math.Max(0,Math.Min(scroll[i,axis],info.max-info.page+1));
   if(target!=info.pos){
    // UIMainClass applies SB_THUMBTRACK; SB_THUMBPOSITION alone is ignored.
    PostMessage(child,0x114+axis,new IntPtr((target<<16)|5),IntPtr.Zero);
    PostMessage(child,0x114+axis,new IntPtr((target<<16)|4),IntPtr.Zero);
    PostMessage(child,0x114+axis,new IntPtr(8),IntPtr.Zero);
   }
  }
 }
 bool Full(int i){
  var h=win[i];if(IsZoomed(h)||IsIconic(h)||!IsWindowVisible(h))return true;
  var b=Box(h);var monitor=Screen.FromHandle(h);
  return i>0&&(GetWindowLong(h,-16)&0x00C00000)==0&&b.Width>=monitor.WorkingArea.Width-2&&b.Height>=monitor.WorkingArea.Height-2;
 }
 void Place(int i){
  var h=win[i];if(PID(h)!=ids[i]||Full(i))return;
  Rectangle target=layout.At(i),r=Box(h),raw=Box(h,false);
  if(!Near(target,r)){
   SetWindowPos(h,IntPtr.Zero,target.X+raw.X-r.X,target.Y+raw.Y-r.Y,target.Width+raw.Width-r.Width,target.Height+raw.Height-r.Height,0x4014);
  }
 }
 void Arrange(int except){
  for(int i=0;i<3;i++)if(i!=except&&!free[i]){Place(i);settle[i]=12;scrollWait[i]=9;}
 }
 void Changed(){dirty=true;lastChange=DateTime.UtcNow;}
 void Save(){
  try{
   var b=layout.outer;int[] v={area.Width,area.Height,b.X,b.Y,b.Width,b.Height,layout.first,layout.second,scroll[1,0],scroll[1,1],scroll[2,0],scroll[2,1]};
   File.WriteAllText(state,String.Join(",",v));dirty=false;
  }catch(IOException){}
 }
 void Load(){
  layout=new Layout(area);
  try{
   int[] v=File.ReadAllText(state).Split(',').Select(int.Parse).ToArray();
   if(v.Length!=12||v[0]!=area.Width||v[1]!=area.Height)return;
   var old=new Layout(new Rectangle(v[2],v[3],v[4],v[5])){first=v[6],second=v[7]};
   if(!old.Valid(minimum)||!Screen.AllScreens.Any(s=>s.WorkingArea.IntersectsWith(old.At(0))))return;
   layout=old;
   for(int i=1;i<=2;i++)for(int k=0;k<2;k++)scroll[i,k]=v[6+2*i+k];
  }catch(Exception){}
 }
 void Moved(IntPtr handle,uint ev,IntPtr h,int obj,int child,uint tid,uint time){

  int i=Array.IndexOf(win,h);if(i<0||PID(h)!=ids[i])return;
  if(ev==10&&!free[i]&&!Full(i)){
   dragging=i;start=layout.Copy();
  }else if(ev==11&&dragging==i){
   dragging=-1;
   if(Full(i)){layout=start;free[i]=true;}
   else{layout=start.Drag(i,Box(h),minimum);Changed();}
   Arrange(-1);
  }
 }
 void Loop(){
  cycle=(cycle+1)%4;

  for(int i=0;i<3;i++){
   if(PID(win[i])!=ids[i]){Save();Application.ExitThread();return;}
   if(i==dragging){
    if(!Full(i)){
     var next=start.Drag(i,Box(win[i]),minimum);
     if(next.outer!=layout.outer||next.first!=layout.first||next.second!=layout.second){layout=next;Arrange(i);}
    }
    continue;
   }
   if(Full(i)){free[i]=true;continue;}
   if(free[i]){free[i]=false;settle[i]=18;scrollWait[i]=14;Log("restore "+labels[i]);}
   if(settle[i]>0){
    settle[i]--;if(settle[i]%3==0)Place(i);
   }
   if(scrollWait[i]>0){
    if(--scrollWait[i]==2||scrollWait[i]==7)ScrollBack(i);
   }else if(i>0&&dragging<0&&cycle==0)Remember(i);
  }
  if(cycle==0)FitTick();
  if(dirty&&dragging<0&&(DateTime.UtcNow-lastChange).TotalSeconds>1)Save();
 }
 void Rejoin(bool reset){
  dragging=-1;
  if(reset){area=Screen.FromHandle(win[0]).WorkingArea;layout=new Layout(area);Changed();}
  for(int i=0;i<3;i++){
   if(PID(win[i])!=ids[i])continue;
   if(IsZoomed(win[i])||IsIconic(win[i]))ShowWindowAsync(win[i],9);
   free[i]=false;settle[i]=18;scrollWait[i]=14;
  }
  Arrange(-1);
 }
 class Keys:NativeWindow,IDisposable{
  public Action run;
  public Keys(){CreateHandle(new CreateParams{Parent=new IntPtr(-3)});RegisterHotKey(Handle,1,0x4003,123);}
  protected override void WndProc(ref Message m){if(m.Msg==0x312){run();return;}base.WndProc(ref m);}
  public void Dispose(){UnregisterHotKey(Handle,1);DestroyHandle();}
 }
 static IntPtr Find(int pid,bool editor){
  IntPtr result=IntPtr.Zero;
  EnumWindows((h,k)=>{
   if(!IsWindowVisible(h)||PID(h)!=pid)return true;
   string c=Kind(h);
   if(editor?c.StartsWith("Chrome_WidgetWin")&&HarborWindow(h):c=="TscShellContainerClass"){result=h;return false;}
   return true;},IntPtr.Zero);return result;
 }
 void Start(int[] selected){
  var namesFile=System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"peers.txt");
  if(System.IO.File.Exists(namesFile)){
   var names=System.IO.File.ReadAllLines(namesFile);
   if(names.Length==2){labels[1]=names[0];labels[2]=names[1];}
  }
  var until=DateTime.UtcNow.AddSeconds(150);
  while(true){
   for(int i=0;i<3;i++){
    if(i==0&&selected[i]==0){
     foreach(var p in Process.GetProcessesByName("Code"))if(Find(p.Id,true)!=IntPtr.Zero){selected[i]=p.Id;break;}
    }
    if(selected[i]>0)win[i]=Find(selected[i],i==0);
   }
   if(win.All(h=>h!=IntPtr.Zero))break;
   if(DateTime.UtcNow>until)throw new Exception("Не найдены три окна. Проверьте вход в RDP и откройте Codex Harbor.");
   Thread.Sleep(400);
  }
  Array.Copy(selected,ids,3);
  area=Screen.FromHandle(win[0]).WorkingArea;
  minimum=Math.Min(640,area.Width/4);
  Load();
  if(!File.Exists(state)){
   var a=Box(win[0]);var b=Box(win[2]);
   if(!Full(0)&&!Full(2)&&a.Right>area.Left+minimum&&b.Left<area.Right-minimum&&b.Left-a.Right>minimum){
    layout.first=a.Right;layout.second=b.Left;
   }
   for(int i=1;i<3;i++)for(int k=0;k<2;k++)scroll[i,k]=Scroll(Surface(win[i]),k).pos;
  }
  var menu=new ContextMenuStrip();
  menu.Items.Add("Вернуть три окна  ·  Ctrl+Alt+F12",null,(s,e)=>Rejoin(false));
  menu.Items.Add("Открыть и выровнять удалённые чаты",null,(s,e)=>ResetFit());
  menu.Items.Add("Три равные части",null,(s,e)=>Rejoin(true));
  menu.Items.Add("Открепить окна и выйти",null,(s,e)=>Application.ExitThread());
  tray.Icon=SystemIcons.Application;tray.Text="Harbor · "+String.Join(" + ",labels);tray.ContextMenuStrip=menu;
  tray.DoubleClick+=(s,e)=>Rejoin(false);tray.Visible=true;
  callback=Moved;hook=SetWinEventHook(10,11,IntPtr.Zero,callback,0,0,2);
  if(hook==IntPtr.Zero)throw new Exception("Не удалось включить совместное перемещение окон.");
  using(var keys=new Keys()){
   keys.run=()=>Rejoin(false);
   tick.Tick+=(s,e)=>Loop();tick.Start();Rejoin(false);Changed();
   Log("connected "+String.Join(",",ids));
   try{Application.Run();}finally{tick.Stop();UnhookWinEvent(hook);tray.Visible=false;tray.Dispose();Save();}
  }
 }
 static int Test(){
  if(!HarborTitle("Codex Harbor · Chats")||!HarborTitle("Handoff Desk · Chats")||HarborTitle("file · Codex Harbor")||HarborTitle("Codex Harbor"))return 10;
  if(!ValidPeer("PC-A")||!ValidPeer("PC-C")||!ValidPeer("PC-B")||ValidPeer("localhost")||ValidPeer("PC-B -v"))return 7;
  if(Guest(new[]{"--fit","", "0","0","640","480"})!=21)return 8;
  if(!ValidLaunch(Guid.NewGuid().ToString("N"))||ValidLaunch("bad")||ValidLaunch(new string('f',32)+";"))return 9;
  for(int w=1200;w<8000;w++){
   var l=new Layout(new Rectangle(-120,0,w,1000));var b=l.At(1);
   var resized=l.Drag(1,Rectangle.FromLTRB(b.Left+23,b.Top,b.Right+41,b.Bottom),240);
   if(resized.first!=l.first+23||resized.second!=l.second+41||resized.At(1).Right!=resized.At(2).Left)return 4;
   b.Offset(-51,72);var moved=l.Drag(1,b,240);
   if(moved.At(1)!=b||moved.At(0).Left!=-171||moved.At(2).Top!=72)return 5;
   if(l.Drag(0,new Rectangle(0,0,10,20),240)!=l)return 6;
  }return 0;
 }
 [STAThread] static int Main(string[] args){
  SetProcessDpiAwarenessContext(new IntPtr(-4));
  if(args.Length>0&&args[0]=="--fit"){try{return Guest(args);}catch(Exception e){Log(e.GetType().Name);return 28;}}
  if(args.Length==1&&args[0]=="--test")return Test();
  if(args.Length==1&&args[0]=="--prepare-title"){PrepareTitle();return 0;}
  bool first;
  using(var guard=new Mutex(true,@"Local\HandoffWindowDock",out first)){
   if(!first)return 0;
   try{Application.EnableVisualStyles();if(args.Length!=3)throw new Exception("Откройте ярлык Codex Harbor.");new Dock().Start(args.Select(int.Parse).ToArray());return 0;}
   catch(Exception e){Log(e.Message);MessageBox.Show(e.Message,"Codex Harbor");return 1;}
  }
 }
}
