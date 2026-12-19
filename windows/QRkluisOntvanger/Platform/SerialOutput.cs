// Bestaande COM-poort: een echte seriële poort, of één kant van een com0com-paar als je dat al hebt.
using System;
using System.IO.Ports;

namespace QRkluisOntvanger.Platform
{
    public sealed class SerialOutput : IDisposable
    {
        readonly object sync = new object();
        SerialPort port;
        string name = "";
        int baud;
        public string LastError { get; private set; } = "";
        public bool IsOpen { get { lock (sync) return port != null && port.IsOpen; } }

        public void Configure(string portName, int baudRate)
        {
            lock (sync)
            {
                if (portName == name && baudRate == baud) return;
                CloseLocked();
                name = portName ?? "";
                baud = baudRate;
                LastError = "";
            }
        }

        /// <summary>Opent de poort als dat nog niet zo is. Onwaar bij een fout (LastError).</summary>
        public bool EnsureOpen()
        {
            lock (sync)
            {
                if (string.IsNullOrEmpty(name)) { LastError = "Kies een COM-poort"; return false; }
                if (port != null && port.IsOpen) return true;
                CloseLocked();
                try
                {
                    port = new SerialPort(name, baud, Parity.None, 8, StopBits.One) { WriteTimeout = 2000, Handshake = Handshake.None, DtrEnable = true, RtsEnable = true };
                    port.Open();
                    LastError = "";
                    return true;
                }
                catch (UnauthorizedAccessException) { LastError = name + " is al in gebruik door een ander programma"; }
                catch (Exception e) { LastError = name + ": " + e.Message; }
                CloseLocked();
                return false;
            }
        }

        public bool Write(byte[] data)
        {
            lock (sync)
            {
                if (!EnsureOpen()) return false;
                try { port.Write(data, 0, data.Length); return true; }
                catch (Exception e) { LastError = name + ": " + e.Message; CloseLocked(); return false; }
            }
        }

        public void Close() { lock (sync) CloseLocked(); }

        void CloseLocked()
        {
            if (port == null) return;
            try { port.Close(); } catch { }
            try { port.Dispose(); } catch { }
            port = null;
        }

        public void Dispose() => Close();
    }
}
