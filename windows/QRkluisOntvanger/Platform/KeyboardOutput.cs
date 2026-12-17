// Toetsenbordmodus: de scan wordt "getypt" in het venster dat op dat moment actief is,
// net als bij een USB-scanner. Werkt zonder driver en zonder beheerdersrechten.
// Let op: Windows laat een gewoon programma niet typen in een programma dat als beheerder draait.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

namespace QRkluisOntvanger.Platform
{
    public static class KeyboardOutput
    {
        const int INPUT_KEYBOARD = 1;
        const uint KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;
        const ushort VK_RETURN = 0x0D, VK_TAB = 0x09;

        [StructLayout(LayoutKind.Sequential)]
        struct INPUT { public int type; public InputUnion u; }

        [StructLayout(LayoutKind.Explicit)]
        struct InputUnion
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }

        [StructLayout(LayoutKind.Sequential)]
        struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }

        [DllImport("user32.dll", SetLastError = true)]
        static extern uint SendInput(uint n, INPUT[] inputs, int size);

        [DllImport("user32.dll")]
        static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);

        /// <summary>Waar als het actieve venster van dit programma zelf is.</summary>
        public static bool OwnWindowActive()
        {
            GetWindowThreadProcessId(GetForegroundWindow(), out var pid);
            return pid == (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
        }

        static INPUT Key(ushort vk, ushort scan, uint flags) =>
            new INPUT { type = INPUT_KEYBOARD, u = new InputUnion { ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags } } };

        static void Press(List<INPUT> list, char c)
        {
            if (c == '\r' || c == '\n') { list.Add(Key(VK_RETURN, 0, 0)); list.Add(Key(VK_RETURN, 0, KEYEVENTF_KEYUP)); }
            else if (c == '\t') { list.Add(Key(VK_TAB, 0, 0)); list.Add(Key(VK_TAB, 0, KEYEVENTF_KEYUP)); }
            else { list.Add(Key(0, c, KEYEVENTF_UNICODE)); list.Add(Key(0, c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)); }
        }

        /// <summary>Typt de tekst. Een CRLF wordt één Enter. Geeft onwaar als Windows de invoer blokkeerde.</summary>
        public static bool Type(string text, bool slow)
        {
            text = text.Replace("\r\n", "\r");
            int size = Marshal.SizeOf(typeof(INPUT));
            if (!slow)
            {
                var all = new List<INPUT>();
                foreach (var c in text) Press(all, c);
                if (all.Count == 0) return true;
                return SendInput((uint)all.Count, all.ToArray(), size) == all.Count;
            }
            foreach (var c in text)
            {
                var one = new List<INPUT>();
                Press(one, c);
                if (SendInput((uint)one.Count, one.ToArray(), size) != one.Count) return false;
                Thread.Sleep(8);
            }
            return true;
        }
    }
}
