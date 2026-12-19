// TCP-uitvoer: programma's maken verbinding met deze poort en krijgen elke scan als bytes,
// net als bij een netwerkscanner. Binnenkomende data wordt genegeerd.
using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Sockets;
using System.Threading;

namespace QRkluisOntvanger.Core
{
    public sealed class TcpOutput : IDisposable
    {
        readonly IPAddress address;
        TcpListener listener;
        volatile bool stopping;
        readonly object sync = new object();
        readonly List<TcpClient> clients = new List<TcpClient>();

        public int Port { get; private set; }
        public event Action StateChanged;
        public int ClientCount { get { lock (sync) return clients.Count; } }

        public TcpOutput(IPAddress address, int port) { this.address = address; Port = port; }

        public void Start()
        {
            listener = new TcpListener(address, Port);
            listener.Start();
            Port = ((IPEndPoint)listener.LocalEndpoint).Port;
            new Thread(AcceptLoop) { IsBackground = true, Name = "tcp-accept" }.Start();
        }

        void AcceptLoop()
        {
            while (!stopping)
            {
                TcpClient c;
                try { c = listener.AcceptTcpClient(); }
                catch { if (stopping) return; Thread.Sleep(200); continue; }
                c.NoDelay = true;
                lock (sync) clients.Add(c);
                Changed();
                new Thread(() => Drain(c)) { IsBackground = true, Name = "tcp-client" }.Start();
            }
        }

        // Leest en negeert wat de client stuurt, zodat we merken wanneer hij weggaat.
        void Drain(TcpClient c)
        {
            var buf = new byte[1024];
            try
            {
                var s = c.GetStream();
                while (s.Read(buf, 0, buf.Length) > 0) { }
            }
            catch { }
            Remove(c);
        }

        void Remove(TcpClient c)
        {
            bool removed;
            lock (sync) removed = clients.Remove(c);
            try { c.Close(); } catch { }
            if (removed) Changed();
        }

        void Changed() { try { StateChanged?.Invoke(); } catch { } }

        /// <summary>Stuurt naar alle verbonden clients; geeft het aantal terug.</summary>
        public int Send(byte[] data)
        {
            TcpClient[] list;
            lock (sync) list = clients.ToArray();
            int n = 0;
            foreach (var c in list)
            {
                try
                {
                    var s = c.GetStream();
                    s.WriteTimeout = 3000;
                    s.Write(data, 0, data.Length);
                    n++;
                }
                catch { Remove(c); }
            }
            return n;
        }

        public void Dispose()
        {
            stopping = true;
            try { listener?.Stop(); } catch { }
            TcpClient[] list;
            lock (sync) { list = clients.ToArray(); clients.Clear(); }
            foreach (var c in list) try { c.Close(); } catch { }
        }
    }
}
