using System;
using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace QRkluisOntvanger
{
    /// <summary>Instellingen, bewaard in %APPDATA%\QRkluis Ontvanger\instellingen.json.</summary>
    public sealed class Settings
    {
        // Eigen virtuele COM-poort (via de virtuele USB-controller van usbip-win2)
        [JsonPropertyName("virtualCom")] public bool VirtualCom { get; set; } = true;
        [JsonPropertyName("usbipPort")] public int UsbIpPort { get; set; } = 3247;

        // Bestaande COM-poort (echte poort of bijvoorbeeld een com0com-paar)
        [JsonPropertyName("serial")] public bool Serial { get; set; }
        [JsonPropertyName("serialPort")] public string SerialPort { get; set; } = "";
        [JsonPropertyName("serialBaud")] public int SerialBaud { get; set; } = 9600;

        // Toetsenbord
        [JsonPropertyName("keyboard")] public bool Keyboard { get; set; }
        [JsonPropertyName("keyboardSlow")] public bool KeyboardSlow { get; set; }

        // TCP
        [JsonPropertyName("tcp")] public bool Tcp { get; set; }
        [JsonPropertyName("tcpPort")] public int TcpPort { get; set; } = 9100;

        // WebSocket
        [JsonPropertyName("ws")] public bool WebSocket { get; set; }
        [JsonPropertyName("wsPort")] public int WebSocketPort { get; set; } = 9101;
        [JsonPropertyName("wsAnyOrigin")] public bool WebSocketAnyOrigin { get; set; }
        [JsonPropertyName("wsOrigins")] public string WebSocketOrigins { get; set; } = "";

        // Netwerk: TCP en WebSocket ook bereikbaar vanaf andere computers
        [JsonPropertyName("network")] public bool Network { get; set; }

        // Opmaak van elke scan
        [JsonPropertyName("prefix")] public string Prefix { get; set; } = "";
        [JsonPropertyName("suffix")] public string Suffix { get; set; } = "crlf";
        [JsonPropertyName("encoding")] public string Encoding { get; set; } = "utf8";

        // Programma
        [JsonPropertyName("autostart")] public bool Autostart { get; set; }
        [JsonPropertyName("startHidden")] public bool StartHidden { get; set; }
        [JsonPropertyName("trayHintShown")] public bool TrayHintShown { get; set; }

        public static string Folder => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "QRkluis Ontvanger");
        static string FilePath => Path.Combine(Folder, "instellingen.json");

        public static readonly JsonSerializerOptions Json = new JsonSerializerOptions { WriteIndented = true };

        public static Settings Load()
        {
            try
            {
                if (File.Exists(FilePath))
                    return Validate(JsonSerializer.Deserialize<Settings>(File.ReadAllText(FilePath), Json) ?? new Settings());
            }
            catch { /* kapot: standaardwaarden */ }
            return new Settings();
        }

        public void Save()
        {
            Directory.CreateDirectory(Folder);
            var tmp = FilePath + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(this, Json));
            if (File.Exists(FilePath)) File.Replace(tmp, FilePath, null);
            else File.Move(tmp, FilePath);
        }

        public static Settings Validate(Settings s)
        {
            s.UsbIpPort = ValidPort(s.UsbIpPort, 3247);
            s.TcpPort = ValidPort(s.TcpPort, 9100);
            s.WebSocketPort = ValidPort(s.WebSocketPort, 9101);
            if (s.SerialBaud < 50 || s.SerialBaud > 4000000) s.SerialBaud = 9600;
            if (Array.IndexOf(new[] { "crlf", "cr", "lf", "tab", "none" }, s.Suffix) < 0) s.Suffix = "crlf";
            if (s.Encoding != "ansi") s.Encoding = "utf8";
            s.Prefix = s.Prefix ?? "";
            if (s.Prefix.Length > 50) s.Prefix = s.Prefix.Substring(0, 50);
            s.SerialPort = s.SerialPort ?? "";
            s.WebSocketOrigins = s.WebSocketOrigins ?? "";
            return s;
        }

        static int ValidPort(int p, int def) => p >= 1024 && p <= 65535 ? p : def;

        public Settings Clone() => JsonSerializer.Deserialize<Settings>(JsonSerializer.Serialize(this, Json), Json);
    }
}
