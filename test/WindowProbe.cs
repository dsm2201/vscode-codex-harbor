// Optional manual UI test. Draw a private test surface; do not capture the user's screen.
using System;
using System.Drawing;
using System.Diagnostics;
using System.Windows.Forms;
internal sealed class WindowProbe:Form {
    protected override bool ShowWithoutActivation {get{return true;}}
    [STAThread] static int Main(){
        using(var form=new WindowProbe()){
            form.Text="Handoff Desk";
            form.ShowInTaskbar=false;
            form.StartPosition=FormStartPosition.Manual;
            form.Location=new Point(28,66);
            form.ClientSize=new Size(230,52);
            form.BackColor=Color.FromArgb(26,38,53);
            form.Controls.Add(new Label{Text="Codex Handoff   /   OK",ForeColor=Color.LightGreen,Location=new Point(14,15),AutoSize=true});
            form.Show();
            form.Refresh();
            Application.DoEvents();
            using(var bmp=new Bitmap(form.Width,form.Height)){
                form.DrawToBitmap(bmp,new Rectangle(Point.Empty,bmp.Size));
                bool ok=form.Visible&&form.IsHandleCreated&&bmp.GetPixel(192,bmp.Height-22).ToArgb()==form.BackColor.ToArgb();
                Console.WriteLine("session={0} interactive={1} visible={2} rendered={3} desktop={4}",
                    Process.GetCurrentProcess().SessionId,Environment.UserInteractive,form.Visible,ok,GetDesktop());
                System.Threading.Thread.Sleep(400);
                return ok&&Environment.UserInteractive?0:1;
            }
        }
    }
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(int tid);
    [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
    [System.Runtime.InteropServices.DllImport("user32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr handle,int index,System.Text.StringBuilder text,int bytes,out int n);
    static string GetDesktop(){
        var text=new System.Text.StringBuilder(256);int size;
        return GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()),2,text,512,out size)?text.ToString():"unknown";
    }
}
