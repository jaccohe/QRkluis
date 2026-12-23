# QRkluis Ontvanger (Windows)

Een Windows-programma dat scans van **QRkluis op je telefoon** ontvangt en doorstuurt naar andere programma's op de computer, alsof er een barcodescanner is aangesloten.

Koppelen gaat net als in de webapp: het programma toont een koppelcode, die scan je met QRkluis op je telefoon (*Koppelen met computer*). Daarna gaat elke scan versleuteld rechtstreeks naar de computer (Trystero/WebRTC, dezelfde code als `js/link.js`). Blokkeert het netwerk WebRTC, zoals op veel kantoren, zet dan onder de koppelcode *Koppelen via een server* aan. De scans gaan dan versleuteld over een gewone beveiligde webverbinding via openbare servers (`js/relay.js`). Controleer voor je werk of dat mag.

## Uitvoer

Zet in het programma aan waar de scans heen moeten (meerdere tegelijk kan):

| Uitvoer | Wat het doet | Beheerdersrechten |
|---|---|---|
| **Virtuele COM-poort** | Een eigen COM-poort (bijv. `COM7`), alsof er een USB-scanner met seriële poort is aangesloten. Kies die poort in je programma. | Eenmalig, voor de driver |
| **Toetsenbord** | Typt de scan in het actieve venster, zoals een USB-scanner. | Nee |
| **TCP-poort** | Programma's verbinden met `127.0.0.1:9100` en krijgen elke scan als tekst. | Nee |
| **WebSocket** | `ws://127.0.0.1:9101/` stuurt elke scan als JSON: `{"type":"scan","value":"…","format":"qr","time":"…"}`. Op `http://127.0.0.1:9101/` staat een testpagina. | Nee |
| **Bestaande COM-poort** | Stuurt naar een poort die al bestaat (echte seriële poort, of een com0com-paar). | Nee |

Per scan kies je het eindteken (Enter/CR LF, CR, LF, Tab of geen), een voorvoegsel en de tekenset (UTF-8 of ANSI). Onzichtbare tekens zoals GS in GS1-codes gaan ongewijzigd mee.

WebSocket: pagina's op `localhost` en gewone programma's mogen altijd verbinden. Andere websites alleen als je ze toevoegt bij *Toegestane websites*, zodat een willekeurige website in je browser niet je scans kan meelezen.

## Installeren

Download `QRkluisOntvanger-Setup-<versie>.exe` bij de [releases](https://github.com/jaccohe/QRkluis/releases) (of als artefact van de laatste [GitHub Actions-run](https://github.com/jaccohe/QRkluis/actions/workflows/windows-ontvanger.yml)). Het installeert per gebruiker in `%LOCALAPPDATA%\Programs\QRkluis Ontvanger`, **zonder beheerdersrechten**. Er is ook een draagbare zip.

Nodig: Windows 10 of 11 (64-bit), .NET Framework 4.8 en Microsoft Edge WebView2. Die zitten standaard in Windows.

Het programma blijft draaien in het systeemvak als je het venster sluit. Afsluiten via de rechtermuisknop op het pictogram. Optioneel: *Starten met Windows*.

## Hoe de virtuele COM-poort werkt (en waarom niet "zelf een driver")

Windows laat een COM-poort alleen door een **kernel-driver** maken, en sinds Windows 10 laadt Windows alleen drivers die **door Microsoft zijn ondertekend**. Daarvoor heb je een EV-certificaat (een paar honderd euro per jaar) en een Microsoft-partneraccount nodig. Een eigen, niet-ondertekende driver werkt alleen in de testmodus van Windows en meestal niet met Secure Boot. Oudere gratis drivers zoals com0com hebben juist daardoor problemen op nieuwe computers (foutcode 52).

Daarom maakt QRkluis Ontvanger de poort zonder eigen driver:

```
Je programma ──opent COM7──► usbser.sys                 (de eigen USB-seriële driver van Windows)
                                 │  ziet een USB-seriële adapter
                      virtuele USB-controller van usbip-win2   (drivers ondertekend door Microsoft)
                                 │  USB/IP over 127.0.0.1
                      QRkluis Ontvanger: software-USB-adapter (USB CDC-ACM) ──► elke scan
```

1. **Eenmalig** installeer je de virtuele USB-controller van [usbip-win2](https://github.com/vadimgrn/usbip-win2) (open source, BSD-licentie, drivers ondertekend door Microsoft, werkt met Secure Boot). Het installatieprogramma zit erbij; klik in QRkluis Ontvanger op **Driver installeren**. Windows vraagt dan één keer om toestemming van een beheerder. Soms is daarna een herstart nodig.
2. Daarna doet QRkluis Ontvanger alles **zonder beheerdersrechten**: het biedt een software-USB-adapter aan op `127.0.0.1` en laat de virtuele controller die "inpluggen". Windows laadt zijn eigen driver en geeft er een COM-nummer aan.
3. Elke scan wordt data van die adapter. Je programma leest hem van de COM-poort, met elke baudrate.

Het COM-nummer kiest Windows (het eerstvolgende vrije nummer). Windows onthoudt het, dus de poort houdt hetzelfde nummer. Wil je een ander nummer, verander dat dan in Apparaatbeheer → Poorten → *USB Serial Device* → Poortinstellingen → Geavanceerd (vraagt beheerdersrechten).

De poort bestaat zolang QRkluis Ontvanger draait.

## Bouwen

```sh
dotnet build windows/QRkluisOntvanger -c Release
```

Het programma is een .NET Framework 4.8-programma (WinForms + WebView2). Het venster is een webpagina in `QRkluisOntvanger/web/`; Trystero en de QR-maker komen uit `vendor/` van de webapp.

GitHub Actions ([`.github/workflows/windows-ontvanger.yml`](../.github/workflows/windows-ontvanger.yml)) bouwt het programma, haalt de nieuwste ondertekende usbip-win2-installatie op, maakt het installatieprogramma (Inno Setup, [`installer/`](installer/)) en test:

- `tests/test_core.py`: de software-USB-adapter (USB/IP-protocol, descriptors, CDC-verzoeken, scans over meerdere USB-pakketten), TCP en WebSocket, tegen `tests/CoreHarness`.
- `tests/test_pairing.mjs`: koppelen met de echte webapp als telefoon, scans versturen, controlecode, opnieuw verbinden en het weigeren van een ander apparaat (met nagebootste Nostr-relays). Met `--server` hetzelfde met WebRTC geblokkeerd, via een server.
- `tests/test_live_relays.mjs`: probeert de echte relays uit `js/relay.js` één voor één met een verzonnen scan.
- Op Windows: installeren zonder beheerdersrechten, en `QRkluisOntvanger.exe --selftest` (driver installeren, poort inpluggen, COM-poort openen, scan teruglezen).

Een release maak je met een tag `ontvanger-v<versie>`, bijvoorbeeld `ontvanger-v1.0.0`.

## Licenties

- [usbip-win2](https://github.com/vadimgrn/usbip-win2): BSD 2-Clause (bijgeleverd in `driver/`).
- [Trystero](https://github.com/dmotz/trystero): MIT.
- [noble-secp256k1](https://github.com/paulmillr/noble-secp256k1): MIT.
- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator): MIT.
- USB-ID `1209:0001` is de test-ID van [pid.codes](https://pid.codes/1209/0001/).
