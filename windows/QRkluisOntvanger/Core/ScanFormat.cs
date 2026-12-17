using System;
using System.Globalization;
using System.Text;

namespace QRkluisOntvanger.Core
{
    /// <summary>Hoe een scan als bytes of tekst wordt verstuurd.</summary>
    public static class ScanFormat
    {
        /// <summary>Eindteken na elke scan: crlf, cr, lf, tab of none.</summary>
        public static string SuffixText(string suffix)
        {
            switch (suffix)
            {
                case "cr": return "\r";
                case "lf": return "\n";
                case "tab": return "\t";
                case "none": return "";
                default: return "\r\n";
            }
        }

        /// <summary>Tekenset: utf8 of ansi (Windows-1252, voor oudere programma's).</summary>
        public static Encoding GetEncoding(string name)
        {
            if (name == "ansi")
            {
                try { return Encoding.GetEncoding(1252, EncoderFallback.ReplacementFallback, DecoderFallback.ReplacementFallback); }
                catch { /* niet beschikbaar: UTF-8 */ }
            }
            return new UTF8Encoding(false);
        }

        public static byte[] ToBytes(string value, string prefix, string suffix, string encoding)
        {
            return GetEncoding(encoding).GetBytes((prefix ?? "") + value + SuffixText(suffix));
        }

        public static string ScanJson(string value, string format, DateTime utc)
        {
            return "{\"type\":\"scan\",\"value\":" + Json(value) + ",\"format\":" + Json(format) +
                   ",\"time\":" + Json(utc.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture)) + "}";
        }

        public static string Json(string s)
        {
            if (s == null) return "null";
            var sb = new StringBuilder(s.Length + 2);
            sb.Append('"');
            foreach (var c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20 || c == '\u2028' || c == '\u2029') sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
            return sb.ToString();
        }
    }
}
