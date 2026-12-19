using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using QRkluisOntvanger.Platform;

namespace QRkluisOntvanger
{
    public sealed class MainForm : Form
    {
        const string Host = "ontvanger.qrkluis.example";
        readonly Bridge bridge;
        readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill };
        readonly NotifyIcon tray = new NotifyIcon();
        readonly Timer stateTimer = new Timer { Interval = 150 };
        bool exiting;
        bool startHidden;
        bool webReady;
        volatile bool stateDirty = true;

        public MainForm(Bridge bridge, bool hidden)
        {
            this.bridge = bridge;
            startHidden = hidden;
            Text = "QRkluis Ontvanger";
            Icon = LoadIcon();
            ClientSize = new Size(1000, 760);
            MinimumSize = new Size(560, 480);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(0xF4, 0xF7, 0xF6);
            Controls.Add(web);

            if (hidden) { Opacity = 0; ShowInTaskbar = false; }

            tray.Icon = Icon;
            tray.Text = "QRkluis Ontvanger";
            tray.Visible = true;
            var menu = new ContextMenuStrip();
            menu.Items.Add("Openen", null, (s, e) => ShowWindow());
            menu.Items.Add("Afsluiten", null, (s, e) => ExitApp());
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += (s, e) => ShowWindow();
            tray.BalloonTipClicked += (s, e) => ShowWindow();

            bridge.StateChanged += () => stateDirty = true;
            stateTimer.Tick += (s, e) => { if (stateDirty && webReady) { stateDirty = false; PostState(); } };
            stateTimer.Start();

            Shown += async (s, e) =>
            {
                if (startHidden) { Hide(); Opacity = 1; ShowInTaskbar = true; }
                await InitWebView();
            };
        }

        static Icon LoadIcon()
        {
            try { return Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
            catch { return SystemIcons.Application; }
        }

        async Task InitWebView()
        {
            try
            {
                var options = new CoreWebView2EnvironmentOptions
                {
                    // Ook als het venster verborgen is (in het systeemvak) moet de koppeling blijven werken.
                    AdditionalBrowserArguments = "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion",
                };
                var dataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "QRkluis Ontvanger", "WebView2");
                var env = await CoreWebView2Environment.CreateAsync(null, dataDir, options);
                await web.EnsureCoreWebView2Async(env);
            }
            catch (Exception ex)
            {
                var r = MessageBox.Show(this,
                    "Voor dit programma is Microsoft Edge WebView2 nodig. Dat zit in Windows 11 en de meeste Windows 10-computers, maar hier ontbreekt het.\n\n" +
                    "Wil je de downloadpagina openen? Installeren kan zonder beheerdersrechten.\n\n(" + ex.Message + ")",
                    "QRkluis Ontvanger", MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
                if (r == DialogResult.Yes) OpenUrl("https://developer.microsoft.com/microsoft-edge/webview2/");
                ExitApp();
                return;
            }

            var core = web.CoreWebView2;
            var webDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "web");
            core.SetVirtualHostNameToFolderMapping(Host, webDir, CoreWebView2HostResourceAccessKind.Deny);
            core.Settings.AreDevToolsEnabled = Debugger.IsAttached || Environment.GetEnvironmentVariable("QRKLUIS_DEVTOOLS") == "1";
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = true;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.NewWindowRequested += (s, e) => { e.Handled = true; OpenUrl(e.Uri); };
            core.NavigationStarting += (s, e) =>
            {
                if (!e.Uri.StartsWith("https://" + Host + "/", StringComparison.OrdinalIgnoreCase)) { e.Cancel = true; OpenUrl(e.Uri); }
            };
            core.WebMessageReceived += OnMessage;
            core.Navigate("https://" + Host + "/index.html");
        }

        void PostState()
        {
            try { web.CoreWebView2?.PostWebMessageAsJson(bridge.StateJson()); } catch { }
        }

        void Post(object msg)
        {
            try { web.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(msg)); } catch { }
        }

        async void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            JsonElement m;
            try { m = JsonDocument.Parse(e.WebMessageAsJson).RootElement; } catch { return; }
            string type = Str(m, "type");
            switch (type)
            {
                case "ready":
                    webReady = true;
                    PostState();
                    break;
                case "scan":
                    {
                        var value = Str(m, "value");
                        var format = Str(m, "format") == "datamatrix" ? "datamatrix" : "qr";
                        if (string.IsNullOrEmpty(value)) return;
                        var result = await bridge.Send(value, format);
                        Post(new { type = "sent", id = Str(m, "id"), result });
                        break;
                    }
                case "settings":
                    {
                        try
                        {
                            var s = JsonSerializer.Deserialize<Settings>(m.GetProperty("settings").GetRawText(), Settings.Json);
                            if (s != null)
                            {
                                var cur = bridge.Settings;
                                s.TrayHintShown = cur.TrayHintShown;
                                bridge.Update(s);
                            }
                        }
                        catch { }
                        break;
                    }
                case "installDriver":
                    {
                        var err = await DriverSetup.Install();
                        Post(new { type = "driverResult", error = err });
                        bridge.RetryVirtualCom();
                        break;
                    }
                case "retryVirtualCom":
                    bridge.RetryVirtualCom();
                    break;
                case "open":
                    OpenUrl(Str(m, "url"));
                    break;
                case "notify":
                    if (!Visible) tray.ShowBalloonTip(3000, "QRkluis Ontvanger", Str(m, "text"), ToolTipIcon.Info);
                    break;
                case "hide":
                    HideToTray();
                    break;
            }
        }

        static string Str(JsonElement m, string name) =>
            m.ValueKind == JsonValueKind.Object && m.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : "";

        static void OpenUrl(string url)
        {
            if (string.IsNullOrEmpty(url)) return;
            if (!(url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))) return;
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
        }

        public void ShowWindow()
        {
            if (InvokeRequired) { BeginInvoke(new Action(ShowWindow)); return; }
            Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
        }

        void HideToTray()
        {
            Hide();
            var s = bridge.Settings;
            if (!s.TrayHintShown)
            {
                tray.ShowBalloonTip(5000, "QRkluis Ontvanger draait door", "Scans komen gewoon binnen. Open het programma weer via dit pictogram; afsluiten doe je via de rechtermuisknop.", ToolTipIcon.Info);
                s.TrayHintShown = true;
                bridge.Update(s);
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!exiting && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                HideToTray();
                return;
            }
            base.OnFormClosing(e);
        }

        void ExitApp()
        {
            exiting = true;
            tray.Visible = false;
            Close();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                stateTimer.Dispose();
                tray.Dispose();
                web.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
