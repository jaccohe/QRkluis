using System;
using System.IO;
using System.IO.Ports;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using QRkluisOntvanger.Platform;

namespace QRkluisOntvanger
{
    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            if (args.Length > 0 && args[0] == "--selftest")
                return SelfTest(args.Length > 1 ? args[1] : null);

            bool hidden = Array.IndexOf(args, "--hidden") >= 0;
            using (var mutex = new Mutex(true, @"Local\QRkluisOntvanger", out bool first))
            using (var showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\QRkluisOntvanger.Show"))
            {
                if (!first)
                {
                    showEvent.Set(); // het draaiende programma laat zijn venster zien
                    return 0;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                var settings = Settings.Load();
                using (var bridge = new Bridge(settings))
                {
                    bridge.Start();
                    var form = new MainForm(bridge, hidden || settings.StartHidden);
                    var waiter = new Thread(() =>
                    {
                        while (showEvent.WaitOne())
                            try { form.ShowWindow(); } catch { }
                    }) { IsBackground = true };
                    waiter.Start();
                    Application.Run(form);
                }
            }
            return 0;
        }

        [DllImport("kernel32.dll")]
        static extern bool AttachConsole(int pid);

        /// <summary>
        /// Test van de virtuele COM-poort, ook gebruikt in GitHub Actions:
        /// apparaat inpluggen, COM-poort openen, testscan versturen en teruglezen.
        /// </summary>
        static int SelfTest(string logFile)
        {
            AttachConsole(-1);
            var log = new StringBuilder();
            Action<string> say = m =>
            {
                var line = DateTime.Now.ToString("HH:mm:ss.fff") + " " + m;
                log.AppendLine(line);
                try { Console.WriteLine(line); } catch { }
            };
            int code = 1;
            try
            {
                say("usbip.exe: " + (VirtualCom.UsbIpExe() ?? "niet gevonden"));
                using (var vc = new VirtualCom(3247))
                {
                    vc.Log += say;
                    vc.Start();
                    vc.Enabled = true;
                    string name = null;
                    for (int i = 0; i < 120 && string.IsNullOrEmpty(name); i++)
                    {
                        Thread.Sleep(500);
                        name = vc.ComName;
                        if (i % 10 == 9) say("status: " + vc.StatusCode + " " + vc.LastError);
                    }
                    if (string.IsNullOrEmpty(name)) throw new Exception("geen COM-poort verschenen (status " + vc.StatusCode + ": " + vc.LastError + ")");
                    say("COM-poort: " + name);
                    using (var sp = new SerialPort(name, 115200) { ReadTimeout = 10000, NewLine = "\r\n", Encoding = new UTF8Encoding(false) })
                    {
                        sp.Open();
                        Thread.Sleep(500);
                        say("baud gezien door apparaat: " + vc.Device.BaudRate + ", poort open: " + vc.Device.PortOpen);
                        var value = "QRKLUIS-TEST-\u001d0123456789-é";
                        if (!vc.Write(Core.ScanFormat.ToBytes(value, "", "crlf", "utf8"))) throw new Exception("schrijven naar apparaat mislukt");
                        var got = sp.ReadLine();
                        say("ontvangen: " + got.Replace("\u001d", "<GS>"));
                        if (got != value) throw new Exception("andere data ontvangen dan verstuurd");
                        // Grote scan
                        var big = new string('A', 3000);
                        vc.Write(Core.ScanFormat.ToBytes(big, "", "crlf", "utf8"));
                        var got2 = sp.ReadLine();
                        if (got2 != big) throw new Exception("grote scan kwam niet goed aan (" + got2.Length + " tekens)");
                        say("grote scan (3000 tekens) goed ontvangen");
                    }
                    say("GESLAAGD");
                    code = 0;
                }
            }
            catch (Exception e) { say("MISLUKT: " + e.Message); }
            if (!string.IsNullOrEmpty(logFile)) try { File.WriteAllText(logFile, log.ToString()); } catch { }
            return code;
        }
    }
}
