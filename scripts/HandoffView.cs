// Read-only sharing from the current input desktop with explicit local consent.
// No mouse/keyboard injection, secure desktop access, audio or recording.
using System;
using System.IO;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
internal sealed class HandoffView : Form {
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr handle,int index,StringBuilder name,int bytes,out int n);
    [DllImport("wtsapi32.dll",CharSet=CharSet.Unicode)] static extern bool WTSQuerySessionInformation(IntPtr server,int session,int type,out IntPtr buf,out int size);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr p);
    static bool Available(){
        IntPtr data;int n;
        if(!WTSQuerySessionInformation(IntPtr.Zero,-1,8,out data,out n))return false;
        try{if(n<4||Marshal.ReadInt32(data)!=0)return false;}finally{WTSFreeMemory(data);}
        IntPtr desk=OpenInputDesktop(0,false,1);
        if(desk==IntPtr.Zero)return false;
        try{
            var name=new StringBuilder(128);
            return GetUserObjectInformation(desk,2,name,256,out n)&&name.ToString()=="Default";
        }finally{CloseDesktop(desk);}
    }
    static string Encode(Bitmap input,int width){
        width=Math.Min(width,input.Width);
        int height=Math.Max(1,(int)Math.Round((double)input.Height*width/input.Width));
        using(var scaled=new Bitmap(width,height,PixelFormat.Format24bppRgb))
        using(var g=Graphics.FromImage(scaled))
        using(var stream=new MemoryStream())
        using(var param=new EncoderParameters(1)){
            g.InterpolationMode=InterpolationMode.HighQualityBilinear;
            g.DrawImage(input,0,0,width,height);
            param.Param[0]=new EncoderParameter(System.Drawing.Imaging.Encoder.Quality,72L);
            scaled.Save(stream,ImageCodecInfo.GetImageEncoders().First(c=>c.MimeType=="image/jpeg"),param);
            return Convert.ToBase64String(stream.ToArray());
        }
    }
    volatile bool approved,stopping;
    readonly Stopwatch age=Stopwatch.StartNew();
    long last;
    readonly Label caption=new Label();
    readonly Button allow=new Button(),stop=new Button();
    readonly ComboBox display=new ComboBox();
    volatile int monitor;
    HandoffView(){
        Text="Codex Harbor";TopMost=true;FormBorderStyle=FormBorderStyle.FixedToolWindow;
        StartPosition=FormStartPosition.CenterScreen;
        ClientSize=new Size(500,166);BackColor=Color.FromArgb(25,33,45);ForeColor=Color.White;
        Font=new Font("Segoe UI",10);
        caption.SetBounds(14,8,470,60);
        caption.Text="Codex Harbor запрашивает просмотр экрана. Будут видны все окна на выбранном мониторе. Управление выключено.";
        display.SetBounds(14,73,468,32);display.DropDownStyle=ComboBoxStyle.DropDownList;
        foreach(var s in Screen.AllScreens)display.Items.Add(s.DeviceName+"   "+s.Bounds.Width+" × "+s.Bounds.Height);
        display.SelectedIndexChanged+=(a,b)=>{monitor=display.SelectedIndex;};
        display.SelectedIndex=Array.FindIndex(Screen.AllScreens,x=>x.Primary);
        allow.SetBounds(14,115,253,38);stop.SetBounds(278,115,204,38);
        stop.Text="Отказать";allow.Text="Показать на 15 мин";
        allow.BackColor=Color.FromArgb(31,108,165);stop.BackColor=Color.FromArgb(173,47,50);
        allow.FlatStyle=stop.FlatStyle=FlatStyle.Flat;
        Controls.AddRange(new Control[]{caption,display,allow,stop});
        stop.Click+=(a,b)=>Close();
        allow.Click+=(a,b)=>{
            allow.Hide();display.Hide();stop.Text="Стоп";stop.SetBounds(222,5,92,34);
            caption.SetBounds(10,11,205,28);caption.Text="● Идёт показ · Codex Harbor";
            ClientSize=new Size(320,45);var r=Screen.AllScreens[monitor].WorkingArea;
            Location=new Point(r.Right-Width-12,r.Top+12);
            approved=true;
        };
        var timer=new System.Windows.Forms.Timer(){Interval=500};
        timer.Tick+=(a,b)=>{
            if(stopping||age.ElapsedMilliseconds> (approved?900000:60000)||
                age.ElapsedMilliseconds-Interlocked.Read(ref last)>15000||!Available())Close();
        };
        Shown+=(a,b)=>{timer.Start();Task.Run((Action)Pump);};
        FormClosing+=(a,b)=>{stopping=true;timer.Stop();};
    }
    void Pump(){
        try{
            while(!stopping){
                string line=Console.ReadLine();
                if(line!="preview"&&line!="live"&&line!="large")break;
                Interlocked.Exchange(ref last,age.ElapsedMilliseconds);
                if(!approved){Console.WriteLine("WAIT");continue;}
                if(!Available())break;
                Rectangle r=Screen.AllScreens[monitor].Bounds;
                if((long)r.Width*r.Height>36000000)break;
                using(var b=new Bitmap(r.Width,r.Height,PixelFormat.Format24bppRgb)){
                    using(var g=Graphics.FromImage(b))g.CopyFromScreen(r.Location,Point.Empty,r.Size);
                    string data=Encode(b,line=="preview"?720:line=="large"?1920:1280);
                    if(stopping||!Available())break;
                    Console.WriteLine(data);
                }
                Thread.Sleep(100);
            }
        }catch(Exception){}finally{stopping=true;}
    }
    [STAThread] static int Main(string[] args){
        if(args.Length==3&&args[0]=="--notice"&&args[2].Length<=48){
            var message=args[1]=="answer"?"Codex ждёт ответа":args[1]=="done"?"Задача выполнена":
                args[1]=="offline"?"Нет связи с Codex":"Проверь ошибку в чате";
            using(var icon=new NotifyIcon()){
                icon.Icon=SystemIcons.Information;icon.Visible=true;
                icon.ShowBalloonTip(4500,"Codex Harbor · "+args[2],message,ToolTipIcon.Info);
                var timer=new System.Windows.Forms.Timer(){Interval=5500};
                timer.Tick+=(a,b)=>{timer.Stop();Application.ExitThread();};
                timer.Start();Application.Run();icon.Visible=false;
            }
            return 0;
        }
        if(args.Length==1&&args[0]=="--self-test"){
            using(var bitmap=new Bitmap(96,48)){
                using(var g=Graphics.FromImage(bitmap))g.Clear(Color.Blue);
                using(var stream=new MemoryStream(Convert.FromBase64String(Encode(bitmap,48))))
                using(var img=Image.FromStream(stream))return img.Width==48&&img.Height==24?0:3;
            }
        }
        if(args.Length!=0||!Environment.UserInteractive||!Available())return 2;
        SetProcessDPIAware();Application.EnableVisualStyles();
        Application.Run(new HandoffView());return 0;
    }
}
