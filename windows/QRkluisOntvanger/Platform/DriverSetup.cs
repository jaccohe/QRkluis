// Eenmalige installatie van de virtuele USB-controller (usbip-win2). Die drivers zijn door Microsoft
// ondertekend, dus ze werken ook met Secure Boot. Installeren van een driver kan in Windows alleen
// met beheerdersrechten; dit is de enige stap die daarom vraagt. Het programma zelf draait daarna zonder.
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading.Tasks;

namespace QRkluisOntvanger.Platform
{
    public static class DriverSetup
    {
        public const string DownloadUrl = "https://github.com/vadimgrn/usbip-win2/releases/latest";

        /// <summary>Het meegeleverde installatieprogramma van usbip-win2, of null.</summary>
        public static string BundledInstaller()
        {
            try
            {
                var dir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "driver");
                if (!Directory.Exists(dir)) return null;
                return Directory.GetFiles(dir, "USBip*.exe").OrderByDescending(f => f).FirstOrDefault();
            }
            catch { return null; }
        }

        /// <summary>Start de installatie (Windows vraagt om toestemming). Geeft een foutmelding terug, of null als het lukte.</summary>
        public static Task<string> Install()
        {
            return Task.Run(() =>
            {
                var setup = BundledInstaller();
                if (setup == null)
                {
                    Process.Start(new ProcessStartInfo(DownloadUrl) { UseShellExecute = true });
                    return "Het installatieprogramma zit niet bij deze versie. De downloadpagina is geopend: installeer USBip (x64) en klik daarna op Opnieuw proberen.";
                }
                try
                {
                    var psi = new ProcessStartInfo(setup, "/SILENT /SUPPRESSMSGBOXES /NORESTART")
                    {
                        UseShellExecute = true,
                        Verb = "runas",
                    };
                    using (var p = Process.Start(psi))
                    {
                        p.WaitForExit();
                        // Inno Setup: 0 = klaar, 8 = klaar maar herstart nodig
                        if (p.ExitCode == 0 || p.ExitCode == 8 || p.ExitCode == 3010) return null;
                        return "De installatie is gestopt (code " + p.ExitCode + ").";
                    }
                }
                catch (Win32Exception e) when (e.NativeErrorCode == 1223)
                {
                    return "Geen toestemming gegeven. Voor de virtuele COM-poort is eenmalig toestemming van een beheerder nodig.";
                }
                catch (Exception e) { return e.Message; }
            });
        }
    }
}
