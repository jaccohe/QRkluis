// Eigen virtuele COM-poort zonder eigen driver.
//
// Dit is een software-USB-apparaat: een USB-seriële adapter (USB CDC-ACM) die alleen in dit
// programma bestaat. We bieden hem aan via het USB/IP-protocol op 127.0.0.1. De virtuele
// USB-controller van usbip-win2 (drivers ondertekend door Microsoft) "steekt hem in". Windows
// ziet dan een gewone USB-seriële adapter en laadt zijn eigen driver (usbser.sys), die er een
// COM-poort van maakt. Elke scan sturen we als data van de adapter naar de computer.
//
// Protocol: https://docs.kernel.org/usb/usbip_protocol.html (versie 1.1.1). Alles big-endian.
// Dit bestand gebruikt alleen .NET-functies die op .NET Framework 4.8 en op .NET 8 bestaan,
// zodat de tests ook op Linux draaien.
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace QRkluisOntvanger.Core
{
    public sealed class UsbIpSerialDevice : IDisposable
    {
        public const string BusId = "1-1";
        public const ushort VendorId = 0x1209;   // pid.codes (open-source vendor-ID)
        public const ushort ProductId = 0x0001;  // pid.codes test-PID
        public const string SerialNumber = "QRKLUIS0001";
        const int MaxBuffered = 64 * 1024;

        // USB/IP
        const ushort UsbIpVersion = 0x0111;
        const ushort OpReqDevlist = 0x8005, OpRepDevlist = 0x0005;
        const ushort OpReqImport = 0x8003, OpRepImport = 0x0003;
        const uint CmdSubmit = 1, CmdUnlink = 2, RetSubmit = 3, RetUnlink = 4;
        const int EPIPE = -32, ECONNRESET = -104;
        const uint BusNum = 1, DevNum = 1;
        const uint SpeedFull = 2;

        readonly IPAddress address;
        TcpListener listener;
        Thread acceptThread;
        volatile bool stopping;

        readonly object sync = new object();
        Session session;                                  // de verbinding van de virtuele USB-controller
        readonly LinkedList<byte[]> buffer = new LinkedList<byte[]>();
        int bufferedBytes;
        readonly byte[] lineCoding = { 0x80, 0x25, 0x00, 0x00, 0x00, 0x00, 0x08 }; // 9600 8N1

        public int Port { get; private set; }
        public event Action<string> Log;
        public event Action StateChanged;

        /// <summary>Waar: de virtuele USB-controller heeft het apparaat ingeplugd.</summary>
        public bool Plugged { get { lock (sync) return session != null; } }
        /// <summary>Waar: een programma heeft de COM-poort open (DTR aan of er staat een leesverzoek klaar).</summary>
        public bool PortOpen { get { lock (sync) return session != null && (session.Dtr || session.BulkIn.Count > 0); } }
        public int BaudRate { get { lock (sync) return lineCoding[0] | lineCoding[1] << 8 | lineCoding[2] << 16 | lineCoding[3] << 24; } }

        public UsbIpSerialDevice(IPAddress address, int port)
        {
            this.address = address;
            Port = port;
        }

        public void Start()
        {
            listener = new TcpListener(address, Port);
            listener.Server.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, false);
            listener.Start();
            Port = ((IPEndPoint)listener.LocalEndpoint).Port;
            acceptThread = new Thread(AcceptLoop) { IsBackground = true, Name = "usbip-accept" };
            acceptThread.Start();
        }

        public void Dispose()
        {
            stopping = true;
            try { listener?.Stop(); } catch { }
            Session s;
            lock (sync) { s = session; session = null; }
            s?.Close();
        }

        /// <summary>Stuur bytes naar het programma dat de COM-poort open heeft. Onwaar als er geen poort is.</summary>
        public bool Write(byte[] data)
        {
            if (data == null || data.Length == 0) return true;
            lock (sync)
            {
                if (session == null) return false;
                buffer.AddLast((byte[])data.Clone());
                bufferedBytes += data.Length;
                while (bufferedBytes > MaxBuffered && buffer.Count > 0)
                {
                    bufferedBytes -= buffer.First.Value.Length;
                    buffer.RemoveFirst();
                }
                Pump(session);
            }
            return true;
        }

        void Emit(string msg) { try { Log?.Invoke(msg); } catch { } }
        void Changed() { try { StateChanged?.Invoke(); } catch { } }

        // ---------------- Verbindingen ----------------

        void AcceptLoop()
        {
            while (!stopping)
            {
                TcpClient client;
                try { client = listener.AcceptTcpClient(); }
                catch { if (stopping) return; Thread.Sleep(200); continue; }
                var t = new Thread(() => HandleClient(client)) { IsBackground = true, Name = "usbip-client" };
                t.Start();
            }
        }

        void HandleClient(TcpClient client)
        {
            Session s = null;
            try
            {
                client.NoDelay = true;
                var stream = client.GetStream();
                var hdr = ReadExact(stream, 8);
                ushort code = BE.U16(hdr, 2);
                if (code == OpReqDevlist)
                {
                    var reply = new MemoryStream();
                    BE.Put16(reply, UsbIpVersion); BE.Put16(reply, OpRepDevlist); BE.Put32(reply, 0);
                    BE.Put32(reply, 1);
                    WriteUsbDevice(reply);
                    // interfaces: CDC communicatie en CDC data
                    reply.Write(new byte[] { 0x02, 0x02, 0x01, 0x00, 0x0A, 0x00, 0x00, 0x00 }, 0, 8);
                    var b = reply.ToArray();
                    stream.Write(b, 0, b.Length);
                    return;
                }
                if (code != OpReqImport) { Emit("USB/IP: onbekend verzoek " + code.ToString("x4")); return; }

                var busid = ReadExact(stream, 32);
                string requested = Encoding.ASCII.GetString(busid).TrimEnd('\0');
                var rep = new MemoryStream();
                BE.Put16(rep, UsbIpVersion); BE.Put16(rep, OpRepImport);
                if (requested != BusId)
                {
                    BE.Put32(rep, 1); // ST_NA
                    var nb = rep.ToArray();
                    stream.Write(nb, 0, nb.Length);
                    return;
                }
                BE.Put32(rep, 0);
                WriteUsbDevice(rep);
                var ok = rep.ToArray();

                s = new Session(client, stream);
                Session old;
                lock (sync)
                {
                    old = session;
                    session = s;
                    s.Write(ok);
                }
                old?.Close();
                Emit("Virtuele USB-poort ingeplugd");
                Changed();
                UrbLoop(s);
            }
            catch (Exception e)
            {
                if (s == null && !stopping) Emit("USB/IP: " + e.Message);
            }
            finally
            {
                bool was = false;
                lock (sync)
                {
                    if (s != null && session == s) { session = null; was = true; buffer.Clear(); bufferedBytes = 0; }
                }
                if (s != null) s.Close(); else try { client.Close(); } catch { }
                if (was) { Emit("Virtuele USB-poort losgekoppeld"); Changed(); }
            }
        }

        void WriteUsbDevice(Stream w)
        {
            var path = new byte[256];
            var p = Encoding.ASCII.GetBytes("/sys/devices/qrkluis/usb1/" + BusId);
            Array.Copy(p, path, p.Length);
            w.Write(path, 0, path.Length);
            var bus = new byte[32];
            var bb = Encoding.ASCII.GetBytes(BusId);
            Array.Copy(bb, bus, bb.Length);
            w.Write(bus, 0, bus.Length);
            BE.Put32(w, BusNum); BE.Put32(w, DevNum); BE.Put32(w, SpeedFull);
            BE.Put16(w, VendorId); BE.Put16(w, ProductId); BE.Put16(w, 0x0100);
            w.WriteByte(0xEF); w.WriteByte(0x02); w.WriteByte(0x01); // misc / IAD
            w.WriteByte(1); // bConfigurationValue
            w.WriteByte(1); // bNumConfigurations
            w.WriteByte(2); // bNumInterfaces
        }

        // ---------------- URB's ----------------

        sealed class Urb { public uint Seq; public int Length; }

        sealed class Session
        {
            readonly TcpClient client;
            readonly Stream stream;
            readonly object writeLock = new object();
            public readonly LinkedList<Urb> BulkIn = new LinkedList<Urb>();
            public readonly LinkedList<Urb> IntIn = new LinkedList<Urb>();
            public bool SerialStateSent;
            public bool Dtr;
            public Session(TcpClient c, Stream s) { client = c; stream = s; }
            public Stream Stream => stream;
            public void Write(byte[] b) { lock (writeLock) stream.Write(b, 0, b.Length); }
            public void Close() { try { client.Close(); } catch { } }
        }

        void UrbLoop(Session s)
        {
            while (true)
            {
                var h = ReadExact(s.Stream, 48);
                uint cmd = BE.U32(h, 0), seq = BE.U32(h, 4), dir = BE.U32(h, 12), ep = BE.U32(h, 16);
                if (cmd == CmdSubmit)
                {
                    int len = BE.I32(h, 24);
                    int npackets = BE.I32(h, 32);
                    var setup = new byte[8];
                    Array.Copy(h, 40, setup, 0, 8);
                    byte[] outData = null;
                    if (dir == 0 && len > 0)
                    {
                        if (len > 1 << 20) throw new IOException("te grote overdracht");
                        outData = ReadExact(s.Stream, len);
                    }
                    if (npackets > 0 && npackets != -1)
                    {
                        if (npackets > 1024) throw new IOException("ongeldige isochrone overdracht");
                        ReadExact(s.Stream, 16 * npackets);
                        SendRet(s, seq, EPIPE, null, 0);
                        continue;
                    }
                    HandleSubmit(s, seq, dir == 1, (int)ep, len, setup, outData);
                }
                else if (cmd == CmdUnlink)
                {
                    uint victim = BE.U32(h, 20);
                    bool found = false;
                    lock (sync)
                    {
                        found = RemoveUrb(s.BulkIn, victim) || RemoveUrb(s.IntIn, victim);
                    }
                    var r = new byte[48];
                    BE.Set32(r, 0, RetUnlink); BE.Set32(r, 4, seq);
                    BE.Set32(r, 20, unchecked((uint)(found ? ECONNRESET : 0)));
                    s.Write(r);
                }
                else throw new IOException("onbekend USB/IP-commando " + cmd);
            }
        }

        static bool RemoveUrb(LinkedList<Urb> list, uint seq)
        {
            for (var n = list.First; n != null; n = n.Next)
                if (n.Value.Seq == seq) { list.Remove(n); return true; }
            return false;
        }

        void SendRet(Session s, uint seq, int status, byte[] data, int actual)
        {
            int n = data == null ? 0 : Math.Min(data.Length, actual);
            var r = new byte[48 + n];
            BE.Set32(r, 0, RetSubmit); BE.Set32(r, 4, seq);
            BE.Set32(r, 20, unchecked((uint)status));
            BE.Set32(r, 24, (uint)actual);
            BE.Set32(r, 32, 0xFFFFFFFF); // geen isochrone overdracht
            if (n > 0) Array.Copy(data, 0, r, 48, n);
            s.Write(r);
        }

        void HandleSubmit(Session s, uint seq, bool dirIn, int ep, int len, byte[] setup, byte[] outData)
        {
            if (ep == 0)
            {
                var result = Control(s, setup, outData, out int status);
                if (status != 0) { SendRet(s, seq, status, null, 0); return; }
                if (dirIn)
                {
                    int n = Math.Min(len, result?.Length ?? 0);
                    SendRet(s, seq, 0, result, n);
                }
                else SendRet(s, seq, 0, null, outData?.Length ?? 0);
                return;
            }
            if (ep == 2 && !dirIn)
            {
                // Data van het programma naar de "scanner": accepteren en negeren.
                SendRet(s, seq, 0, null, outData?.Length ?? 0);
                return;
            }
            if (ep == 2 && dirIn)
            {
                lock (sync)
                {
                    s.BulkIn.AddLast(new Urb { Seq = seq, Length = len });
                    Pump(s);
                }
                Changed();
                return;
            }
            if (ep == 1 && dirIn)
            {
                lock (sync)
                {
                    if (!s.SerialStateSent && len >= 10)
                    {
                        // SERIAL_STATE: DCD en DSR aan, zodat programma's zien dat er een apparaat is.
                        s.SerialStateSent = true;
                        var note = new byte[] { 0xA1, 0x20, 0, 0, 0, 0, 0x02, 0x00, 0x03, 0x00 };
                        SendRet(s, seq, 0, note, note.Length);
                    }
                    else s.IntIn.AddLast(new Urb { Seq = seq, Length = len });
                }
                return;
            }
            SendRet(s, seq, EPIPE, null, 0);
        }

        // Onder lock(sync).
        void Pump(Session s)
        {
            while (s.BulkIn.Count > 0 && buffer.Count > 0)
            {
                var urb = s.BulkIn.First.Value;
                s.BulkIn.RemoveFirst();
                var chunk = new MemoryStream();
                while (buffer.Count > 0 && chunk.Length < urb.Length)
                {
                    var first = buffer.First.Value;
                    int take = (int)Math.Min(first.Length, urb.Length - chunk.Length);
                    chunk.Write(first, 0, take);
                    bufferedBytes -= take;
                    buffer.RemoveFirst();
                    if (take < first.Length)
                    {
                        var rest = new byte[first.Length - take];
                        Array.Copy(first, take, rest, 0, rest.Length);
                        buffer.AddFirst(rest);
                    }
                }
                var data = chunk.ToArray();
                try { SendRet(s, urb.Seq, 0, data, data.Length); }
                catch { s.Close(); return; }
            }
        }

        // ---------------- Descriptors en besturingsverzoeken ----------------

        static readonly byte[] DeviceDescriptor =
        {
            18, 0x01, 0x00, 0x02,       // USB 2.0
            0xEF, 0x02, 0x01, 64,       // misc-klasse met IAD, max. pakket 64
            (byte)(VendorId & 0xFF), (byte)(VendorId >> 8),
            (byte)(ProductId & 0xFF), (byte)(ProductId >> 8),
            0x00, 0x01,                 // bcdDevice 1.00
            1, 2, 3,                    // fabrikant, product, serienummer
            1,                          // één configuratie
        };

        static readonly byte[] ConfigDescriptor = BuildConfig();

        static byte[] BuildConfig()
        {
            var body = new List<byte>();
            body.AddRange(new byte[] { 8, 0x0B, 0, 2, 0x02, 0x02, 0x01, 0 });          // IAD: interfaces 0-1, CDC ACM
            body.AddRange(new byte[] { 9, 0x04, 0, 0, 1, 0x02, 0x02, 0x01, 0 });       // interface 0: CDC communicatie
            body.AddRange(new byte[] { 5, 0x24, 0x00, 0x10, 0x01 });                   // header, CDC 1.10
            body.AddRange(new byte[] { 5, 0x24, 0x01, 0x00, 0x01 });                   // call management
            body.AddRange(new byte[] { 4, 0x24, 0x02, 0x02 });                         // ACM: line coding + serial state
            body.AddRange(new byte[] { 5, 0x24, 0x06, 0x00, 0x01 });                   // union 0 -> 1
            body.AddRange(new byte[] { 7, 0x05, 0x81, 0x03, 16, 0, 16 });              // EP1 IN interrupt
            body.AddRange(new byte[] { 9, 0x04, 1, 0, 2, 0x0A, 0x00, 0x00, 0 });       // interface 1: CDC data
            body.AddRange(new byte[] { 7, 0x05, 0x02, 0x02, 64, 0, 0 });               // EP2 OUT bulk
            body.AddRange(new byte[] { 7, 0x05, 0x82, 0x02, 64, 0, 0 });               // EP2 IN bulk
            int total = 9 + body.Count;
            var cfg = new List<byte> { 9, 0x02, (byte)(total & 0xFF), (byte)(total >> 8), 2, 1, 0, 0x80, 50 };
            cfg.AddRange(body);
            return cfg.ToArray();
        }

        static byte[] StringDescriptor(int index)
        {
            if (index == 0) return new byte[] { 4, 0x03, 0x09, 0x04 };
            string s;
            switch (index)
            {
                case 1: s = "QRkluis"; break;
                case 2: s = "QRkluis Ontvanger"; break;
                case 3: s = SerialNumber; break;
                default: return null;
            }
            var u = Encoding.Unicode.GetBytes(s);
            var d = new byte[2 + u.Length];
            d[0] = (byte)d.Length; d[1] = 0x03;
            Array.Copy(u, 0, d, 2, u.Length);
            return d;
        }

        byte[] Control(Session s, byte[] setup, byte[] outData, out int status)
        {
            status = 0;
            byte type = setup[0], req = setup[1];
            int value = setup[2] | setup[3] << 8;
            int kind = type & 0x60;
            if (kind == 0x00) // standaard
            {
                switch (req)
                {
                    case 0x06: // GET_DESCRIPTOR
                        {
                            int dt = value >> 8, di = value & 0xFF;
                            byte[] d = null;
                            if (dt == 1) d = DeviceDescriptor;
                            else if (dt == 2) d = ConfigDescriptor;
                            else if (dt == 3) d = StringDescriptor(di);
                            if (d == null) status = EPIPE; // o.a. device qualifier, BOS
                            return d;
                        }
                    case 0x00: return new byte[] { 0, 0 };           // GET_STATUS
                    case 0x08: return new byte[] { 1 };              // GET_CONFIGURATION
                    case 0x0A: return new byte[] { 0 };              // GET_INTERFACE
                    case 0x01: case 0x03: case 0x05: case 0x09: case 0x0B: return null; // CLEAR/SET_FEATURE, SET_ADDRESS, SET_CONFIGURATION, SET_INTERFACE
                    default: status = EPIPE; return null;
                }
            }
            if (kind == 0x20) // klasse (CDC)
            {
                switch (req)
                {
                    case 0x20: // SET_LINE_CODING
                        if (outData != null && outData.Length >= 7)
                            lock (sync) Array.Copy(outData, lineCoding, 7);
                        Changed();
                        return null;
                    case 0x21: // GET_LINE_CODING
                        lock (sync) return (byte[])lineCoding.Clone();
                    case 0x22: // SET_CONTROL_LINE_STATE
                        lock (sync) s.Dtr = (value & 1) != 0;
                        Changed();
                        return null;
                    case 0x23: return null; // SEND_BREAK
                    default: status = EPIPE; return null;
                }
            }
            status = EPIPE;
            return null;
        }

        // ---------------- Hulpjes ----------------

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
    }

    static class BE
    {
        public static ushort U16(byte[] b, int o) => (ushort)(b[o] << 8 | b[o + 1]);
        public static uint U32(byte[] b, int o) => (uint)(b[o] << 24 | b[o + 1] << 16 | b[o + 2] << 8 | b[o + 3]);
        public static int I32(byte[] b, int o) => unchecked((int)U32(b, o));
        public static void Set32(byte[] b, int o, uint v) { b[o] = (byte)(v >> 24); b[o + 1] = (byte)(v >> 16); b[o + 2] = (byte)(v >> 8); b[o + 3] = (byte)v; }
        public static void Put16(Stream s, ushort v) { s.WriteByte((byte)(v >> 8)); s.WriteByte((byte)v); }
        public static void Put32(Stream s, uint v) { s.WriteByte((byte)(v >> 24)); s.WriteByte((byte)(v >> 16)); s.WriteByte((byte)(v >> 8)); s.WriteByte((byte)v); }
    }
}
