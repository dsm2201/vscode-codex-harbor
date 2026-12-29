// Task Scheduler must start a GUI-subsystem executable: a console application
// can activate Windows Terminal before its own window options are processed.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text.RegularExpressions;

[assembly: AssemblyTitle("Codex Harbor snapshot host")]
[assembly: AssemblyDescription("Run a scheduled project snapshot without opening a terminal")]
internal static class SnapshotHost
{
    private static int Main(string[] args)
    {
        try
        {
            var dir = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory);
            string entry;
            string arguments;
            if (dir.Name == "runner" && args.Length == 0)
            {
                entry = "snapshots.js";
                arguments = @".\snapshots.js";
            }
            else if (dir.Name == "managed-v1" && args.Length >= 1 &&
                     Regex.IsMatch(args[0], @"\A[a-z][a-z0-9-]{0,31}\z"))
            {
                // Only the fixed managed job and its two optional switches.
                string device = args[0];
                int next = 1;
                bool proxy = next < args.Length && args[next] == "--proxy";
                if (proxy) next++;
                string only = "";
                if (next + 2 == args.Length && args[next] == "--only" &&
                    Regex.IsMatch(args[next + 1], @"\A[a-z0-9][a-z0-9_-]{0,80}\z"))
                {
                    only = " " + args[next + 1];
                    next += 2;
                }
                if (next != args.Length) return 64;
                entry = "run.js";
                arguments = (proxy ? "--use-env-proxy " : "") + @".\run.js " + device + only;
            }
            else return 64;

            var node = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                                    @"nodejs\node.exe");
            if (!File.Exists(node) || !File.Exists(Path.Combine(dir.FullName, entry))) return 66;
            var start = new ProcessStartInfo(node, arguments) {
                WorkingDirectory = dir.FullName,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true
            };
            start.EnvironmentVariables.Remove("NODE_OPTIONS");
            start.EnvironmentVariables.Remove("NODE_PATH");
            using (var child = Process.Start(start))
            {
                child.StandardInput.Close();
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        catch (Exception) { return 70; }
    }
}
