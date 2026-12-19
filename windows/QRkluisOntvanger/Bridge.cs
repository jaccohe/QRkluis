// Verdeelt elke ontvangen scan over de gekozen uitvoer: virtuele COM-poort, bestaande COM-poort,
// toetsenbord, TCP en WebSocket. Houdt ook de status bij voor het venster.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;
using QRkluisOntvanger.Core;
using QRkluisOntvanger.Platform;

namespace QRkluisOntvanger
{
    public sealed class Bridge : IDisposable
    {
        public const string Version = "1.0.0";
        readonly object sync = new object();
        Settings settings;
        VirtualCom virtualCom;
        readonly SerialOutput serial = new SerialOutput();
        TcpOutput tcp;
        WebSocketOutput ws;
        string tcpError = "", wsError = "", usbipError = "";
        readonly LinkedList<object> history = new LinkedList<object>();
        readonly LinkedList<string> log = new LinkedList<string>();
        readonly SemaphoreSlim sendLock = new SemaphoreSlim(1, 1);

        public event Action StateChanged;

        public Bridge(Settings s)
        {
            settings = Settings.Validate(s);
        }

        public Settings Settings { get { lock (sync) return settings.Clone(); } }

        public void Start()
        {
            StartVirtualCom();
            ApplyListeners(null);
            serial.Configure(settings.SerialPort, settings.SerialBaud);
        }

        void StartVirtualCom()
        {
            virtualCom = new VirtualCom(settings.UsbIpPort);
            virtualCom.StateChanged += Changed;
            virtualCom.Log += AddLog;
            try
            {
                virtualCom.Start();
                usbipError = "";
            }
            catch (Exception e)
            {
                usbipError = "Poort " + settings.UsbIpPort + " voor de virtuele USB-poort is bezet (" + e.Message + ")";
                AddLog(usbipError);
            }
            virtualCom.Enabled = settings.VirtualCom && usbipError == "";
        }

        public void Update(Settings next)
        {
            next = Settings.Validate(next);
            Settings prev;
            lock (sync) { prev = settings; settings = next; }
            try { next.Save(); } catch (Exception e) { AddLog("Instellingen opslaan mislukt: " + e.Message); }
            if (prev.UsbIpPort != next.UsbIpPort)
            {
                virtualCom.Dispose();
                StartVirtualCom();
            }
            else virtualCom.Enabled = next.VirtualCom && usbipError == "";
            serial.Configure(next.SerialPort, next.SerialBaud);
            if (!next.Serial) serial.Close();
            ApplyListeners(prev);
            if (prev.Autostart != next.Autostart) SetAutostart(next.Autostart);
            Changed();
        }

        void ApplyListeners(Settings prev)
        {
            var s = settings;
            var addr = s.Network ? IPAddress.Any : IPAddress.Loopback;
            bool netChanged = prev == null || prev.Network != s.Network;

            if (tcp != null && (!s.Tcp || netChanged || prev.TcpPort != s.TcpPort)) { tcp.Dispose(); tcp = null; }
            if (s.Tcp && tcp == null)
            {
                try { var t = new TcpOutput(addr, s.TcpPort); t.StateChanged += Changed; t.Start(); tcp = t; tcpError = ""; }
                catch (Exception e) { tcpError = "Poort " + s.TcpPort + " is bezet of niet toegestaan (" + e.Message + ")"; AddLog(tcpError); }
            }
            if (!s.Tcp) tcpError = "";

            if (ws != null && (!s.WebSocket || netChanged || prev.WebSocketPort != s.WebSocketPort)) { ws.Dispose(); ws = null; }
            if (s.WebSocket && ws == null)
            {
                try
                {
                    var w = new WebSocketOutput(addr, s.WebSocketPort)
                    {
                        HelloJson = "{\"type\":\"hello\",\"app\":\"QRkluis Ontvanger\",\"version\":\"" + Version + "\"}",
                    };
                    w.StateChanged += Changed;
                    w.Log += AddLog;
                    w.Start();
                    ws = w;
                    wsError = "";
                }
                catch (Exception e) { wsError = "Poort " + s.WebSocketPort + " is bezet of niet toegestaan (" + e.Message + ")"; AddLog(wsError); }
            }
            if (!s.WebSocket) wsError = "";
            if (ws != null)
            {
                ws.AllowAnyOrigin = s.WebSocketAnyOrigin;
                ws.AllowedOrigins = s.WebSocketOrigins.Split(new[] { '\n', '\r', ',', ' ' }, StringSplitOptions.RemoveEmptyEntries);
            }
        }

        public static void SetAutostart(bool on)
        {
            try
            {
                using (var k = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run"))
                {
                    if (on) k.SetValue("QRkluis Ontvanger", "\"" + System.Windows.Forms.Application.ExecutablePath + "\" --hidden");
                    else k.DeleteValue("QRkluis Ontvanger", false);
                }
            }
            catch { }
        }

        // ---------------- Scans ----------------

        /// <summary>Verstuurt een scan naar alle gekozen uitvoer. Geeft per uitvoer terug of het lukte.</summary>
        public async Task<Dictionary<string, object>> Send(string value, string format)
        {
            var s = Settings;
            var result = new Dictionary<string, object>();
            await sendLock.WaitAsync();
            try
            {
                if (s.VirtualCom)
                {
                    var b = ScanFormat.ToBytes(value, s.Prefix, s.Suffix, s.Encoding);
                    result["virtualCom"] = virtualCom.Write(b);
                }
                if (s.Serial)
                {
                    var b = ScanFormat.ToBytes(value, s.Prefix, s.Suffix, s.Encoding);
                    result["serial"] = await Task.Run(() => serial.Write(b));
                }
                if (s.Tcp && tcp != null)
                {
                    var b = ScanFormat.ToBytes(value, s.Prefix, s.Suffix, s.Encoding);
                    result["tcp"] = await Task.Run(() => tcp.Send(b)) > 0;
                }
                if (s.WebSocket && ws != null)
                    result["ws"] = ws.Broadcast(ScanFormat.ScanJson(value, format, DateTime.UtcNow)) > 0;
                if (s.Keyboard)
                {
                    if (KeyboardOutput.OwnWindowActive()) { result["keyboard"] = false; AddLog("Toetsenbord: niet getypt, want dit venster is actief. Klik eerst in het programma waar de scan heen moet."); }
                    else
                    {
                        var text = (s.Prefix ?? "") + value + ScanFormat.SuffixText(s.Suffix);
                        result["keyboard"] = await Task.Run(() => KeyboardOutput.Type(text, s.KeyboardSlow));
                    }
                }
            }
            finally { sendLock.Release(); }

            lock (sync)
            {
                history.AddFirst(new { value, format, time = DateTime.Now.ToString("HH:mm:ss"), result });
                while (history.Count > 25) history.RemoveLast();
            }
            Changed();
            return result;
        }

        // ---------------- Status ----------------

        void AddLog(string m)
        {
            lock (sync)
            {
                log.AddFirst(DateTime.Now.ToString("HH:mm:ss") + "  " + m);
                while (log.Count > 50) log.RemoveLast();
            }
            Changed();
        }

        void Changed() { try { StateChanged?.Invoke(); } catch { } }

        public string StateJson()
        {
            Settings s;
            object[] hist;
            string[] logs;
            lock (sync) { s = settings.Clone(); hist = history.ToArray(); logs = log.ToArray(); }
            var dev = virtualCom.Device;
            var state = new
            {
                type = "state",
                version = Version,
                settings = s,
                ports = System.IO.Ports.SerialPort.GetPortNames().Distinct().OrderBy(p => p.Length).ThenBy(p => p).ToArray(),
                virtualCom = new
                {
                    status = usbipError != "" ? "error" : virtualCom.StatusCode,
                    port = virtualCom.ComName,
                    baud = dev.BaudRate,
                    error = usbipError != "" ? usbipError : virtualCom.LastError,
                    installer = DriverSetup.BundledInstaller() != null,
                },
                serial = new { open = serial.IsOpen, error = s.Serial ? serial.LastError : "" },
                tcp = new { running = tcp != null, clients = tcp?.ClientCount ?? 0, error = tcpError },
                ws = new { running = ws != null, clients = ws?.ClientCount ?? 0, error = wsError },
                history = hist,
                log = logs,
            };
            return JsonSerializer.Serialize(state);
        }

        public void RetryVirtualCom() => virtualCom.RetryNow();

        public void Dispose()
        {
            virtualCom?.Dispose();
            serial.Dispose();
            tcp?.Dispose();
            ws?.Dispose();
        }
    }
}
