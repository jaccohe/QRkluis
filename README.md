# QRkluis

**Versie 1.13.0** · Live op GitHub Pages: **<https://jaccohe.github.io/QRkluis/>**

Een webapp (PWA) om QR-codes te **scannen**, **op je apparaat te bewaren**, te **bewerken** en zelf te **maken**. Werkt offline dankzij een service worker. Er gaat niets naar een server: alles staat in IndexedDB in je eigen browser. Alleen als je je telefoon aan je computer koppelt, gaan scans (versleuteld, rechtstreeks) naar je eigen computer. Blokkeert je netwerk een directe verbinding, dan kun je er zelf voor kiezen om ze versleuteld via openbare servers te sturen.

## Functies

- **Scannen** met de camera (achtercamera), of vanuit een afbeelding. Leest QR-codes én Data Matrix. Gebruikt de ingebouwde `BarcodeDetector` waar die bestaat (zoals Chrome op Android), en anders [jsQR](https://github.com/cozmo/jsQR) voor QR en [ZXing](https://github.com/zxing-js/library) voor Data Matrix.
- **Kluis**: alle opgeslagen codes met zoeken, filter (favorieten, gescand, gemaakt), naam, notitie en favoriet.
- **Geschiedenis**: elke scan wordt automatisch bewaard (de laatste 500), ook als je hem niet in de kluis zet. Zoeken, openen, kopiëren, alsnog opslaan in de kluis of wissen.
- **Bekijken**: tik op een code in de kluis of bij favorieten voor een groot bekijkvenster met openen, kopiëren, downloaden en favoriet maken.
- **Ontleden**: knop bij een scan, in het bekijkvenster en in de geschiedenis. Toont onzichtbare tekens (zoals GS), splitst op een scheidingsteken (automatisch herkend of zelf gekozen, ook een eigen teken, of meerdere tekens tegelijk), optioneel in sleutel en waarde, en leest GS1-codes (GTIN, batch, vervaldatum, enz.) uit. Geef de velden namen en bewaar dat als **sjabloon**: codes met dezelfde opbouw worden daarna vanzelf zo ontleed. Sjablonen gaan mee in de back-up.
- **Help**: de knop **?** rechtsboven legt alle onderdelen uit, met een zoekvak. In Ontleden, de sjablooneditor en Gegevens aanpassen opent **?** direct de juiste uitleg.
- **Gegevens aanpassen**: past een code op een sjabloon, dan verschijnt bij de scan en in het bekijkvenster de knop *Gegevens aanpassen*. Je ziet alleen de velden, in groepen per scheidingsteken, met een live voorbeeld. Sla op over de bestaande code of als nieuwe code.
- **Bewerken**: via de knop Bewerken pas naam, inhoud en notitie aan; de QR-code wordt live opnieuw getekend. Openen, kopiëren, downloaden als PNG of verwijderen.
- **Maken**: QR-code of Data Matrix, met tekst, link, wifi, e-mail, telefoon en sms, met keuze voor foutcorrectie. Downloaden als PNG, delen (waar de browser dat kan) of opslaan in de kluis. Gemaakt met [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator).
- **Sjablonen**: onder Maken bij *Mijn sjablonen* maak, bewerk en verwijder je sjablonen, ook zonder eerst een code te scannen: naam, scheidingsteken, optioneel sleutel/waarde-teken en voorvoegsel, en de velden (met optioneel een vaste waarde en een eigen scheidingsteken naar het volgende veld, bijv. `PKG|123;2026-12-17#Amsterdam`). Kies een sjabloon bij *Soort* om er een nieuwe code mee te maken. Met *Delen als QR* deel je een sjabloon; scan die QR op een ander apparaat en tik *Sjabloon importeren*. De QR bevat de tekst `QRKLUIS:SJABLOON:1:` gevolgd door JSON.
- **Scans naar je computer sturen**: koppel je telefoon aan QRkluis op je computer (knop rechtsboven). De computer toont een koppelcode met een willekeurige kamernaam en een lang wachtwoord; scan die met je telefoon. Daarna gaat elke scan direct naar de computer. Gebouwd met [Trystero](https://github.com/dmotz/trystero) (WebRTC, eerste contact via Nostr-relays, versleuteld met het wachtwoord). Alleen het eerst gekoppelde apparaat wordt geaccepteerd; beide tonen een controlecode. Trystero wordt pas geladen als je koppelt. Blokkeert het netwerk WebRTC (zoals op kantoor), zet dan bij de koppelcode *Koppelen via een server* aan: de scans gaan dan end-to-end versleuteld (ECDH P-256, AES-256-GCM) over `wss://` op poort 443 via openbare Nostr-relays. De lijst staat in `js/relay.js`. Dit gebeurt nooit vanzelf en de telefoon vraagt eerst om akkoord.
- **Windows-programma (QRkluis Ontvanger)**: ontvangt de scans op een Windows-computer en stuurt ze naar een eigen virtuele COM-poort, het toetsenbord, een TCP-poort of een WebSocket, alsof er een barcodescanner is aangesloten. Installeren zonder beheerdersrechten. Zie [windows/](windows/README.md).
- **Back-up**: exporteren en importeren als JSON-bestand.
- **Installeerbaar** als app (manifest + iconen) en volledig **offline** te gebruiken.

## Lokaal draaien

Geen build nodig. Start een statische server in de map, bijvoorbeeld:

```sh
python3 -m http.server 8000
```

en open <http://localhost:8000>. De camera en de service worker werken alleen via `https://` of `localhost`.

## Online

De app draait op GitHub Pages: <https://jaccohe.github.io/QRkluis/>. Pages publiceert de branch `main` (map `/`), dus elke merge naar `main` staat binnen een paar minuten live. Open de link op je telefoon en kies "Toevoegen aan beginscherm" om hem als app te installeren.

## Versies en updates

Het versienummer staat op twee plekken die gelijk moeten blijven: `js/version.js` (getoond onderaan het tabblad Kluis) en `VERSION` in `sw.js`. Verhoog beide bij elke release. Doordat `sw.js` dan verandert, ziet de browser de update, haalt hij alle bestanden vers op in een nieuwe cache (`qrkluis-<versie>`) en herlaadt de app zichzelf één keer. Voeg nieuwe bestanden ook toe aan de lijst `ASSETS` in `sw.js`.

| Versie | Wijzigingen |
| --- | --- |
| 1.13.0 | Koppelen via een server, voor netwerken die WebRTC blokkeren (zoals op kantoor): zelf aan te zetten bij de koppelcode, end-to-end versleuteld over een gewone beveiligde webverbinding. Knop *Verbinding testen* laat zien wat een netwerk blokkeert |
| 1.12.0 | Ontleden verbeterd: pakt gecodeerde en gecomprimeerde inhoud vanzelf uit (Base64, hex, Base45/HC1, URL-codering, gzip, zlib/deflate, ook in lagen); herkent vanzelf webadressen (met parameters), wifi, visitekaartjes (vCard/MECARD), agenda-afspraken, betaalverzoeken (SEPA, met IBAN-controle), e-mail, sms, locaties en JSON; herkent meerdere scheidingstekens tegelijk; velden staan bovenaan met instellingen en sjabloon ingeklapt; tik op een veld om het in de ruwe inhoud op te lichten |
| 1.11.0 | Scans van je telefoon direct naar QRkluis op je computer sturen: koppelen via een QR-code, versleuteld rechtstreeks tussen de apparaten (Trystero/WebRTC), controlecode, alleen het gekoppelde apparaat wordt geaccepteerd, uitleg in het helpmenu |
| 1.10.0 | Helpmenu: knop ? rechtsboven met uitleg over alle onderdelen, met zoeken; ook een ? bij Ontleden, de sjablooneditor en Gegevens aanpassen |
| 1.9.0 | Gegevens aanpassen: past een gescande of opgeslagen code op een sjabloon, dan pas je de waarden aan in een eenvoudig formulier met groepen, zonder sjablooninstellingen; opslaan over de bestaande code of als nieuwe. Opgeslagen sjablonen staan nu direct na het openen van de app bij Maken |
| 1.8.0 | Eindteken in sjablonen en bij Ontleden: zie of het einde van de code is bereikt; bij een 2de of 3de scheidingsteken een gekleurde scheidslijn tussen groepen velden; scheidingstekens in kleur in de ruwe inhoud |
| 1.7.1 | Meerdere eigen tekens typen in één tekstvak (`|;#`), reeksen met spaties ertussen (`:: ;;`), onzichtbare tekens als `\x1D`, `\t`, `\n`; eigen teken per veld in de sjablooneditor |
| 1.7.0 | Meerdere scheidingstekens: per veld een eigen teken in sjablonen, en in Ontleden splitsen op meerdere tekens tegelijk. Overzichtelijk bij veel data: compacte tabel, zoeken in velden, lege velden verbergen, ruwe inhoud inklapbaar, lange inhoud ingeklapt |
| 1.6.0 | Sjablonen zelf maken en beheren (in Maken), codes maken met een sjabloon, sjablonen delen en importeren via een QR-code |
| 1.5.0 | Ontleden: onzichtbare tekens tonen, splitsen op scheidingsteken, sleutel/waarde, GS1, sjablonen die vanzelf herkend worden |
| 1.4.0 | Data Matrix scannen (camera en afbeelding) en tekenen: opgeslagen Data Matrix-scans worden als Data Matrix getoond, codetype kiezen bij maken en bewerken |
| 1.3.1 | Fix: updates kwamen soms half binnen (mix van oude en nieuwe bestanden), waardoor o.a. opslaan in de kluis niet meer werkte. De app laadt nu altijd één complete versie en herlaadt zichzelf na een update |
| 1.3.0 | Tik op een QR in de kluis opent eerst een bekijkvenster (grote QR, openen, kopiëren, favoriet); bewerken via de knop Bewerken |
| 1.2.0 | Scangeschiedenis: elke scan wordt automatisch bewaard (laatste 500), met zoeken, opslaan in kluis en wissen |
| 1.1.0 | Camera start direct bij openen, favorieten op het scanscherm, versienummer in de app |
| 1.0.0 | Eerste versie: scannen, kluis, bewerken, maken, back-up, offline |

## Structuur

```
index.html            schermen: Scannen, Kluis, Maken en het bewerkvenster
styles.css            opmaak (licht en donker)
js/version.js         versienummer
js/db.js              opslag in IndexedDB
js/qr.js              soort herkennen, inhoud opbouwen, QR tekenen
js/decoder.js         ontleden: scheidingstekens, GS1, sjablonen
js/link.js            koppelen van telefoon en computer (Trystero)
js/relay.js           koppelen via een server als WebRTC geblokkeerd is
js/nettest.js         verbinding testen: wat blokkeert dit netwerk?
js/app.js             app-logica
sw.js                 service worker (offline)
manifest.webmanifest  PWA-manifest
vendor/               jsQR (Apache-2.0), ZXing (Apache-2.0), qrcode-generator (MIT) Trystero (MIT, gebundeld) en noble-secp256k1 (MIT, gebundeld)
```
