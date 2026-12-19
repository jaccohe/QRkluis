using System;
using System.Net;
using System.Text;
using QRkluisOntvanger.Core;

static class Program
{
    static int Main(string[] args)
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        // Testtekst komt als UTF-8 binnen, ook op Windows (daar is de console anders ANSI/OEM).
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        var dev = new UsbIpSerialDevice(IPAddress.Loopback, 0);
        var tcp = new TcpOutput(IPAddress.Loopback, 0);
        var ws = new WebSocketOutput(IPAddress.Loopback, 0) { HelloJson = "{\"type\":\"hello\",\"app\":\"test\"}" };
        dev.Log += m => Console.Error.WriteLine("[usbip] " + m);
        dev.Start(); tcp.Start(); ws.Start();
        Console.WriteLine($"READY {dev.Port} {tcp.Port} {ws.Port}");
        Console.Out.Flush();
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            if (line == "STATE") { Console.WriteLine($"STATE plugged={dev.Plugged} open={dev.PortOpen} baud={dev.BaudRate} tcp={tcp.ClientCount} ws={ws.ClientCount}"); Console.Out.Flush(); continue; }
            var value = line.Replace("<GS>", "\x1d");
            bool d = dev.Write(ScanFormat.ToBytes(value, "", "crlf", "utf8"));
            int t = tcp.Send(ScanFormat.ToBytes(value, "", "crlf", "ansi"));
            int w = ws.Broadcast(ScanFormat.ScanJson(value, "qr", DateTime.UtcNow));
            Console.WriteLine($"SENT usb={d} tcp={t} ws={w}");
            Console.Out.Flush();
        }
        dev.Dispose(); tcp.Dispose(); ws.Dispose();
        return 0;
    }
}
