// WebSocket-uitvoer (RFC 6455) zonder extra onderdelen: webapps en andere programma's
// verbinden met ws://127.0.0.1:<poort>/ en krijgen elke scan als JSON-bericht:
//   {"type":"scan","value":"...","format":"qr","time":"2026-12-17T18:40:00.000Z"}
// Een gewone browseraanvraag op http://127.0.0.1:<poort>/ geeft een testpagina.
//
// Veiligheid: een willekeurige website in je browser kan ook naar localhost verbinden. Daarom
// laten we standaard alleen verbindingen toe zonder Origin (gewone programma's), van pagina's
// op localhost, en van websites die je zelf toevoegt.
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace QRkluisOntvanger.Core
{
    public sealed class WebSocketOutput : IDisposable
    {
        const string Magic = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
        readonly IPAddress address;
        TcpListener listener;
        volatile bool stopping;
        readonly object sync = new object();
        readonly List<Client> clients = new List<Client>();

        public int Port { get; private set; }
        public bool AllowAnyOrigin { get; set; }
        public string[] AllowedOrigins { get; set; } = new string[0];
        public string HelloJson { get; set; } = "{\"type\":\"hello\"}";
        public event Action StateChanged;
        public event Action<string> Log;
        public int ClientCount { get { lock (sync) return clients.Count; } }

        sealed class Client
        {
            public TcpClient Tcp;
            public Stream Stream;
            public readonly object WriteLock = new object();
        }

        public WebSocketOutput(IPAddress address, int port) { this.address = address; Port = port; }

        public void Start()
        {
            listener = new TcpListener(address, Port);
            listener.Start();
            Port = ((IPEndPoint)listener.LocalEndpoint).Port;
            new Thread(AcceptLoop) { IsBackground = true, Name = "ws-accept" }.Start();
        }

        void AcceptLoop()
        {
            while (!stopping)
            {
                TcpClient c;
                try { c = listener.AcceptTcpClient(); }
                catch { if (stopping) return; Thread.Sleep(200); continue; }
                new Thread(() => Handle(c)) { IsBackground = true, Name = "ws-client" }.Start();
            }
        }

        public bool OriginAllowed(string origin)
        {
            if (string.IsNullOrEmpty(origin)) return true;
            if (AllowAnyOrigin) return true;
            Uri u;
            if (Uri.TryCreate(origin, UriKind.Absolute, out u) && (u.Scheme == "http" || u.Scheme == "https"))
            {
                var h = u.Host.Trim('[', ']');
                if (h == "localhost" || h == "127.0.0.1" || h == "::1") return true;
            }
            foreach (var a in AllowedOrigins ?? new string[0])
                if (string.Equals(a.Trim().TrimEnd('/'), origin.TrimEnd('/'), StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        void Handle(TcpClient tcp)
        {
            Client client = null;
            try
            {
                tcp.NoDelay = true;
                var s = tcp.GetStream();
                s.ReadTimeout = 10000;
                var head = ReadHead(s);
                if (head == null) return;
                var lines = head.Split(new[] { "\r\n" }, StringSplitOptions.None);
                var request = lines[0].Split(' ');
                var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                for (int i = 1; i < lines.Length; i++)
                {
                    int c = lines[i].IndexOf(':');
                    if (c > 0) headers[lines[i].Substring(0, c).Trim()] = lines[i].Substring(c + 1).Trim();
                }
                string upgrade, key, origin;
                headers.TryGetValue("Upgrade", out upgrade);
                headers.TryGetValue("Sec-WebSocket-Key", out key);
                headers.TryGetValue("Origin", out origin);

                if (request.Length < 2 || request[0] != "GET") { Respond(s, "405 Method Not Allowed", "text/plain", "Alleen GET"); return; }
                if (!string.Equals(upgrade, "websocket", StringComparison.OrdinalIgnoreCase) || string.IsNullOrEmpty(key))
                {
                    if (request[1] == "/" || request[1].StartsWith("/?")) Respond(s, "200 OK", "text/html; charset=utf-8", TestPage);
                    else Respond(s, "404 Not Found", "text/plain", "Niet gevonden");
                    return;
                }
                if (!OriginAllowed(origin))
                {
                    Emit("WebSocket geweigerd voor " + origin + " (voeg de website toe bij Toegestane websites)");
                    Respond(s, "403 Forbidden", "text/plain", "Deze website mag geen scans ontvangen. Voeg hem toe in QRkluis Ontvanger.");
                    return;
                }
                string accept;
                using (var sha = SHA1.Create())
                    accept = Convert.ToBase64String(sha.ComputeHash(Encoding.ASCII.GetBytes(key + Magic)));
                var resp = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n";
                var rb = Encoding.ASCII.GetBytes(resp);
                s.Write(rb, 0, rb.Length);
                s.ReadTimeout = Timeout.Infinite;

                client = new Client { Tcp = tcp, Stream = s };
                lock (sync) clients.Add(client);
                Changed();
                SendFrame(client, 0x1, Encoding.UTF8.GetBytes(HelloJson));
                ReadLoop(client);
            }
            catch { }
            finally
            {
                if (client != null) Remove(client);
                else try { tcp.Close(); } catch { }
            }
        }

        static string ReadHead(Stream s)
        {
            var sb = new StringBuilder();
            var one = new byte[1];
            while (sb.Length < 8192)
            {
                if (s.Read(one, 0, 1) <= 0) return null;
                sb.Append((char)one[0]);
                if (sb.Length >= 4 && sb[sb.Length - 1] == '\n' && sb[sb.Length - 2] == '\r' && sb[sb.Length - 3] == '\n' && sb[sb.Length - 4] == '\r')
                    return sb.ToString(0, sb.Length - 4);
            }
            return null;
        }

        static void Respond(Stream s, string status, string type, string body)
        {
            var b = Encoding.UTF8.GetBytes(body);
            var h = Encoding.ASCII.GetBytes("HTTP/1.1 " + status + "\r\nContent-Type: " + type + "\r\nContent-Length: " + b.Length + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
            s.Write(h, 0, h.Length);
            s.Write(b, 0, b.Length);
        }

        void ReadLoop(Client c)
        {
            var s = c.Stream;
            while (true)
            {
                var h = ReadExact(s, 2);
                int op = h[0] & 0x0F;
                bool masked = (h[1] & 0x80) != 0;
                long len = h[1] & 0x7F;
                if (len == 126) { var e = ReadExact(s, 2); len = e[0] << 8 | e[1]; }
                else if (len == 127) { var e = ReadExact(s, 8); len = 0; for (int i = 0; i < 8; i++) len = len << 8 | e[i]; }
                if (len > 65536) return;
                var mask = masked ? ReadExact(s, 4) : null;
                var payload = ReadExact(s, (int)len);
                if (mask != null) for (int i = 0; i < payload.Length; i++) payload[i] ^= mask[i & 3];
                if (op == 0x8) { try { SendFrame(c, 0x8, payload.Length >= 2 ? new[] { payload[0], payload[1] } : new byte[0]); } catch { } return; }
                if (op == 0x9) SendFrame(c, 0xA, payload);
                // tekst/binair/pong: negeren
            }
        }

        static void SendFrame(Client c, int op, byte[] payload)
        {
            var ms = new MemoryStream();
            ms.WriteByte((byte)(0x80 | op));
            if (payload.Length < 126) ms.WriteByte((byte)payload.Length);
            else if (payload.Length < 65536) { ms.WriteByte(126); ms.WriteByte((byte)(payload.Length >> 8)); ms.WriteByte((byte)payload.Length); }
            else { ms.WriteByte(127); for (int i = 7; i >= 0; i--) ms.WriteByte((byte)((long)payload.Length >> (8 * i))); }
            ms.Write(payload, 0, payload.Length);
            var b = ms.ToArray();
            lock (c.WriteLock) c.Stream.Write(b, 0, b.Length);
        }

        /// <summary>Stuurt een tekstbericht naar alle clients; geeft het aantal terug.</summary>
        public int Broadcast(string json)
        {
            Client[] list;
            lock (sync) list = clients.ToArray();
            var data = Encoding.UTF8.GetBytes(json);
            int n = 0;
            foreach (var c in list)
            {
                try { SendFrame(c, 0x1, data); n++; }
                catch { Remove(c); }
            }
            return n;
        }

        void Remove(Client c)
        {
            bool removed;
            lock (sync) removed = clients.Remove(c);
            try { c.Tcp.Close(); } catch { }
            if (removed) Changed();
        }

        void Changed() { try { StateChanged?.Invoke(); } catch { } }
        void Emit(string m) { try { Log?.Invoke(m); } catch { } }

        static byte[] ReadExact(Stream s, int n)
        {
            var b = new byte[n];
            int off = 0;
            while (off < n)
            {
                int r = s.Read(b, off, n - off);
                if (r <= 0) throw new EndOfStreamException();
                off += r;
            }
            return b;
        }

        public void Dispose()
        {
            stopping = true;
            try { listener?.Stop(); } catch { }
            Client[] list;
            lock (sync) { list = clients.ToArray(); clients.Clear(); }
            foreach (var c in list) try { c.Tcp.Close(); } catch { }
        }

        const string TestPage = @"<!DOCTYPE html>
<html lang=""nl""><head><meta charset=""utf-8""><title>QRkluis Ontvanger - WebSocket-test</title>
<style>body{font:15px system-ui,sans-serif;margin:2rem;max-width:50rem;color:#17302c}code,pre{background:#eef4f3;padding:.1rem .3rem;border-radius:4px}
li{margin:.3rem 0;font-family:ui-monospace,Consolas,monospace;word-break:break-all}#s{font-weight:600}</style></head>
<body><h1>WebSocket-test</h1><p>Status: <span id=""s"">verbinden…</span></p>
<p>Verbind vanuit je eigen code met <code id=""u""></code>. Elke scan komt binnen als JSON:</p>
<pre>{""type"":""scan"",""value"":""..."",""format"":""qr"",""time"":""...""}</pre>
<h2>Ontvangen scans</h2><ol id=""l""></ol>
<script>
const url='ws://'+location.host+'/';document.getElementById('u').textContent=url;
function go(){const ws=new WebSocket(url);const s=document.getElementById('s');
ws.onopen=()=>s.textContent='verbonden';ws.onclose=()=>{s.textContent='niet verbonden, opnieuw proberen…';setTimeout(go,2000)};
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.type!=='scan')return;const li=document.createElement('li');
li.textContent=m.value.replace(/\x1d/g,'<GS>');document.getElementById('l').prepend(li)}}go();
</script></body></html>";
    }
}
