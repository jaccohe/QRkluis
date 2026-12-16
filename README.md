# QRkluis

Een webapp (PWA) om QR-codes te **scannen**, **op je apparaat te bewaren**, te **bewerken** en zelf te **maken**. Werkt offline dankzij een service worker. Er gaat niets naar een server: alles staat in IndexedDB in je eigen browser.

## Functies

- **Scannen** met de camera (achtercamera), of vanuit een afbeelding. Gebruikt de ingebouwde `BarcodeDetector` waar die bestaat en anders [jsQR](https://github.com/cozmo/jsQR).
- **Kluis**: alle opgeslagen codes met zoeken, filter (favorieten, gescand, gemaakt), naam, notitie en favoriet.
- **Bewerken**: pas naam, inhoud en notitie aan; de QR-code wordt live opnieuw getekend. Openen, kopiëren, downloaden als PNG of verwijderen.
- **Maken**: tekst, link, wifi, e-mail, telefoon en sms, met keuze voor foutcorrectie. Downloaden als PNG, delen (waar de browser dat kan) of opslaan in de kluis. Gemaakt met [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator).
- **Back-up**: exporteren en importeren als JSON-bestand.
- **Installeerbaar** als app (manifest + iconen) en volledig **offline** te gebruiken.

## Lokaal draaien

Geen build nodig. Start een statische server in de map, bijvoorbeeld:

```sh
python3 -m http.server 8000
```

en open <http://localhost:8000>. De camera en de service worker werken alleen via `https://` of `localhost`.

## Online zetten

Het zijn alleen statische bestanden, dus elke statische host werkt, zoals GitHub Pages (Settings → Pages → branch `main`, map `/`).

## Updates uitrollen

De service worker bewaart de app in de cache `qrkluis-vN` (in `sw.js`). Verhoog dat nummer bij elke release, en voeg nieuwe bestanden toe aan de lijst `ASSETS`, zodat gebruikers de nieuwe versie krijgen.

## Structuur

```
index.html            schermen: Scannen, Kluis, Maken en het bewerkvenster
styles.css            opmaak (licht en donker)
js/db.js              opslag in IndexedDB
js/qr.js              soort herkennen, inhoud opbouwen, QR tekenen
js/app.js             app-logica
sw.js                 service worker (offline)
manifest.webmanifest  PWA-manifest
vendor/               jsQR (Apache-2.0) en qrcode-generator (MIT)
```
