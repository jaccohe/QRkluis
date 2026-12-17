// Beheer van de eigen virtuele COM-poort op Windows:
//  - zoeken naar de virtuele USB-controller van usbip-win2 (eenmalig met beheerdersrechten geïnstalleerd),
//  - ons software-USB-apparaat laten "inpluggen" met usbip.exe (kan zonder beheerdersrechten),
//  - uitzoeken welk COM-nummer Windows eraan gaf.
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;
using QRkluisOntvanger.Core;

namespace QRkluisOntvanger.Platform
{
    public sealed class VirtualCom : IDisposable
    {
        readonly UsbIpSerialDevice device;
        readonly object sync = new object();
        Timer timer;
        bool enabled;
        bool attaching;
        int hubPort;                 // poortnummer op de virtuele USB-hub, voor loskoppelen
        int failures;
        DateTime nextAttempt = DateTime.MinValue;
        string lastError = "";
        string comName = "";
        int searching;

        public event Action StateChanged;
        public event Action<string> Log;

        public VirtualCom(int usbIpPort)
        {
            device = new UsbIpSerialDevice(IPAddress.Loopback, usbIpPort);
            device.StateChanged += OnDeviceChanged;
            device.Log += m => Log?.Invoke(m);
        }

        public UsbIpSerialDevice Device => device;

        public void Start()
        {
            device.Start();
            timer = new Timer(_ => Tick(), null, 500, 5000);
        }

        public bool Enabled
        {
            get { lock (sync) return enabled; }
            set
            {
                lock (sync) { enabled = value; failures = 0; nextAttempt = DateTime.MinValue; lastError = ""; }
                if (!value) Task.Run(() => Detach());
                else Task.Run(() => Tick());
                Changed();
            }
        }

        // ---------------- Status ----------------

        public static string UsbIpExe()
        {
            foreach (var root in new[] { Environment.GetEnvironmentVariable("ProgramW6432"), Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) })
            {
                if (string.IsNullOrEmpty(root)) continue;
                var p = Path.Combine(root, "USBip", "usbip.exe");
                if (File.Exists(p)) return p;
            }
            // Via de deïnstallatiegegevens (als het ergens anders staat)
            foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
            {
                try
                {
                    using (var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, view))
                    using (var un = hklm.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"))
                    {
                        if (un == null) continue;
                        foreach (var name in un.GetSubKeyNames())
                            using (var k = un.OpenSubKey(name))
                            {
                                var dn = k?.GetValue("DisplayName") as string;
                                var loc = k?.GetValue("InstallLocation") as string;
                                if (dn != null && dn.StartsWith("USBip", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrEmpty(loc))
                                {
                                    var p = Path.Combine(loc, "usbip.exe");
                                    if (File.Exists(p)) return p;
                                }
                            }
                    }
                }
                catch { }
            }
            return null;
        }

        public static bool DriverInstalled => UsbIpExe() != null;

        public string StatusCode
        {
            get
            {
                bool driver = DriverInstalled;
                lock (sync)
                {
                    if (!enabled) return "off";
                    if (!driver) return "nodriver";
                    if (device.Plugged) return string.IsNullOrEmpty(comName) ? "starting" : (device.PortOpen ? "open" : "ready");
                    if (attaching) return "attaching";
                    return string.IsNullOrEmpty(lastError) ? "attaching" : "error";
                }
            }
        }

        public string ComName { get { lock (sync) return comName; } }
        public string LastError { get { lock (sync) return lastError; } }

        void Changed() { try { StateChanged?.Invoke(); } catch { } }

        void OnDeviceChanged()
        {
            if (!device.Plugged) lock (sync) { comName = ""; }
            else if (string.IsNullOrEmpty(ComName) && Interlocked.Exchange(ref searching, 1) == 0)
                Task.Run(() => { try { WaitForComName(); } finally { Interlocked.Exchange(ref searching, 0); } });
            Changed();
        }

        void WaitForComName()
        {
            for (int i = 0; i < 40 && device.Plugged; i++)
            {
                var name = FindComName();
                if (!string.IsNullOrEmpty(name))
                {
                    lock (sync) comName = name;
                    Log?.Invoke("Virtuele COM-poort: " + name);
                    Changed();
                    return;
                }
                Thread.Sleep(500);
            }
        }

        /// <summary>Zoekt het COM-nummer dat Windows aan ons apparaat gaf (leesbaar zonder beheerdersrechten).</summary>
        public static string FindComName()
        {
            var present = System.IO.Ports.SerialPort.GetPortNames();
            string id = string.Format("VID_{0:X4}&PID_{1:X4}", UsbIpSerialDevice.VendorId, UsbIpSerialDevice.ProductId);
            try
            {
                using (var usb = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Enum\USB"))
                {
                    if (usb == null) return null;
                    foreach (var dev in usb.GetSubKeyNames().Where(n => n.StartsWith(id, StringComparison.OrdinalIgnoreCase)))
                        using (var dk = usb.OpenSubKey(dev))
                            foreach (var inst in dk.GetSubKeyNames())
                                using (var p = dk.OpenSubKey(inst + @"\Device Parameters"))
                                {
                                    var name = p?.GetValue("PortName") as string;
                                    if (!string.IsNullOrEmpty(name) && present.Contains(name, StringComparer.OrdinalIgnoreCase)) return name;
                                }
                }
            }
            catch { }
            return null;
        }

        // ---------------- Inpluggen ----------------

        void Tick()
        {
            lock (sync)
            {
                if (!enabled || attaching || device.Plugged) return;
                if (DateTime.UtcNow < nextAttempt) return;
                attaching = true;
            }
            try { Attach(); }
            finally { lock (sync) attaching = false; Changed(); }
        }

        void Attach()
        {
            var exe = UsbIpExe();
            if (exe == null) { lock (sync) { lastError = ""; nextAttempt = DateTime.UtcNow.AddSeconds(10); } return; }
            Changed();
            string args = "--tcp-port " + device.Port + " attach --remote 127.0.0.1 --bus-id " + UsbIpSerialDevice.BusId + " --terse";
            var r = Run(exe, args + " --once", 30000);
            if (r.Code != 0 && (r.Output.IndexOf("once", StringComparison.OrdinalIgnoreCase) >= 0 || r.Output.IndexOf("extra", StringComparison.OrdinalIgnoreCase) >= 0))
                r = Run(exe, args, 30000); // oudere usbip.exe zonder --once
            if (r.Code == 0)
            {
                int.TryParse(new string(r.Output.Trim().TakeWhile(char.IsDigit).ToArray()), out var port);
                lock (sync) { hubPort = port; failures = 0; lastError = ""; }
                Log?.Invoke("Virtuele USB-poort aangesloten (hubpoort " + port + ")");
                // Het apparaat meldt zich via de USB/IP-verbinding; het COM-nummer volgt in OnDeviceChanged.
                for (int i = 0; i < 20 && !device.Plugged; i++) Thread.Sleep(250);
            }
            else
            {
                lock (sync)
                {
                    failures++;
                    lastError = string.IsNullOrWhiteSpace(r.Output) ? "usbip.exe gaf foutcode " + r.Code : r.Output.Trim();
                    nextAttempt = DateTime.UtcNow.AddSeconds(Math.Min(300, 5 * Math.Pow(2, Math.Min(failures, 6))));
                }
                Log?.Invoke("Inpluggen mislukt: " + LastError);
            }
        }

        public void Detach()
        {
            int port;
            lock (sync) { port = hubPort; hubPort = 0; }
            var exe = UsbIpExe();
            if (exe != null && port > 0) Run(exe, "detach --port " + port, 10000);
        }

        /// <summary>Probeer nu meteen opnieuw (bijv. na installatie van de driver).</summary>
        public void RetryNow()
        {
            lock (sync) { failures = 0; nextAttempt = DateTime.MinValue; lastError = ""; }
            Task.Run(() => Tick());
        }

        public struct RunResult { public int Code; public string Output; }

        public static RunResult Run(string exe, string args, int timeoutMs)
        {
            try
            {
                var psi = new ProcessStartInfo(exe, args)
                {
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8,
                    StandardErrorEncoding = Encoding.UTF8,
                };
                using (var p = Process.Start(psi))
                {
                    var o = p.StandardOutput.ReadToEndAsync();
                    var e = p.StandardError.ReadToEndAsync();
                    if (!p.WaitForExit(timeoutMs)) { try { p.Kill(); } catch { } return new RunResult { Code = -1, Output = "usbip.exe reageert niet" }; }
                    return new RunResult { Code = p.ExitCode, Output = (o.Result + "\n" + e.Result).Trim() };
                }
            }
            catch (Exception ex) { return new RunResult { Code = -1, Output = ex.Message }; }
        }

        /// <summary>Stuurt bytes naar de virtuele COM-poort.</summary>
        public bool Write(byte[] data) => Enabled && device.Plugged && device.Write(data);

        public void Dispose()
        {
            timer?.Dispose();
            Detach();
            device.Dispose();
        }
    }
}
