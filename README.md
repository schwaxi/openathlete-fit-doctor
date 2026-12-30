# OpenAthlete FIT-Doctor (inoffiziell)

Kleiner Begleiter für dein selbst gehostetes [OpenAthlete](https://github.com/openathleteorg/openathlete): er
sieht sich **alle Aktivitäten** an und meldet, wo die Aufzeichnung nicht stimmen kann – mit denselben Regeln wie
die [FIT-Werkstatt](https://github.com/schwaxi/fit-werkstatt). Auffällige Aktivitäten kannst du reparieren lassen
(neue FIT-Datei), das Original markieren, es aus den Bestwerten/Rekorden ausschließen oder – wo es sinnvoll ist –
in OpenAthlete durch die reparierte Datei ersetzen.

Kein offizielles OpenAthlete-Produkt, sondern ein eigener Sidecar. Er läuft neben OpenAthlete im selben
Docker-Netz und spricht mit derselben API wie die Web-App (`/auth/login`, `/event`, `/event/:id/fit`, …).

## Was geprüft wird

Die Regeln stammen unverändert aus der FIT-Werkstatt (`app/clean-edit.js`):

| Kanal | Regeln |
|---|---|
| **Puls** | unmöglich außerhalb 30–230 bpm, Spitze (> 30 bpm Abstand zum Median der Nachbarn), Wert steht still ≥ 60 s, **Puls-Sprung** (Aufstehen), über Maximalpuls (wenn gesetzt) |
| **Leistung** | unmöglich außerhalb 0–2500 W, Spitze (600 W über Median, nur nach oben), Wert steht still ≥ 60 s (> 0 W) |
| **Trittfrequenz** | unmöglich außerhalb 0–230 rpm, Spitze, Wert steht still ≥ 60 s |
| **Höhe** | unmöglich außerhalb −500–9000 m, Spitze (> 30 m Abstand zum Median) |
| **Geschwindigkeit / Tempo** | unmöglich außerhalb 0–108 km/h, Spitze, Stillstand ≥ 60 s (> 2 km/h) |
| **Distanz** | Distanzsprung / Rückschritt zwischen zwei Messpunkten (mehr als 108 km/h Schritt; war die Distanz davor still, weil GPS weg war, deckt der Befund die ganze Standphase ab), **GPS-Ausreißer** (Punkt unmöglich weit von beiden Nachbarn) |

Ampel: 🔴 = mindestens ein „Problem“ (unmöglicher Wert, über Maximalpuls, Distanzsprung, GPS-Ausreißer),
🟡 = nur Hinweise (Spitzen, Stillstand, Puls-Sprung), 🟢 = unauffällig.

## Was der FIT-Doctor kann

- **Scan** über alle Aktivitäten (Jahre 2000 bis jetzt, neueste zuerst) – läuft im Hintergrund mit Fortschrittsanzeige, hält sich an 429-Antworten der API, merkt sich das Ergebnis in `data/scan.json`. „Nur neue prüfen“ nimmt nur Aktivitäten, die noch nicht im Cache sind.
- **Liste** der auffälligen Aktivitäten (🟡/🔴), Filter nach Ampel, **Sportart** und **Fehlerart** (z. B. „Distanzsprung“ ausblenden – bleibt in `localStorage` gemerkt, „alle“ setzt zurück), Suche nach Name/Datum.
- **Detail**: alle Befunde mit Zeitfenster, Messpunkten, Werten und was vorgeschlagen wird.
- **„Kein Fehler – passt so“**: markiert eine Aktivität als geprüft (Fehlalarm, `dismissed` im Scan-Cache) – nichts wird in OpenAthlete geändert, sie zählt nicht mehr als auffällig/🔴 und ist unter Filter „✅ geprüft: kein Fehler“ wieder aufhebbar; überlebt einen erneuten Scan.
- **Rollout-Checkliste** pro auffälliger Aktivität: Garmin ersetzt · Strava · Runalyze · intervals.icu · OpenAthlete abhakbar (`rollout` im Scan-Cache, überlebt Rescan); Filter „Rollout offen“, Flag „Rollout n/5“ in der Liste. Garmin ist die Quelle – Strava/Runalyze/intervals.icu ziehen von dort nach; Garmin-Löschungen werden nicht an die Ziele weitergegeben, alte Kopien dort von Hand löschen.
- **Archiv** (`data/archiv/`): Knopf „Original ins Archiv“ (`POST /api/activity/<id>/archive`) legt `<eventId>-<datum>-<name>-original.fit` und, falls vorhanden, `…-repariert.fit` ab; „Ersetzen“ archiviert jetzt automatisch zuerst das Original und bricht ab, wenn das Archivieren scheitert. Download: `/api/activity/<id>/archive.fit?kind=original|repaired`.
- **Fehlerliste (JSON)** für eigene Auswertungen (`GET /api/export/flagged.json`, Button im Scan-Kopf): alle offenen auffälligen Aktivitäten mit Befunden (Kanal, Art, t0/t1 Unix-Sekunden UTC + von/bis ISO, min/max), zusätzlich als `data/flagged-export.json`. Damit kann z. B. ein digitaler Zwilling die betroffenen Aktivitäten auslassen oder die Fehlerfenster ausklammern.
- **Diagramm direkt im Detail** (eingebettet): beim Aufklappen einer Aktivität erscheint unter den Befunden die FIT-Werkstatt-Ansicht (`/werkstatt/?embed=1&fit=…`). Kanal und Zoomfenster folgen dem angeklickten Befund (Klick auf „Distanzsprung 11:02–11:06“ → Distanz-Kurve auf dieses Zeitfenster gezoomt, ±30 s Rand). „In neuem Tab öffnen“ öffnet die Werkstatt offen mit der FIT der Aktivität (einzelne Befunde-Links haben früher den Kanal vorausgewählt). Dafür liegt unter `app/public/werkstatt/` eine Kopie der Werkstatt (statische Dateien, `clean-ui.js` hat den `?fit=`/`embed`-Lader zusätzlich; `index.html` blendet bei `embed` Kopf/Fuß/Drop-Fläche aus) und der Server liefert die FIT unter `/api/activity/<id>/fit`.
- **Reparieren (Vorschau)**: wendet die vorgeschlagenen Aktionen an (interpolieren / entfernen / GPS-Ausreißer), zeigt Vorher/Nachher (Ø/Max je Kanal), Restbefunde – und legt die reparierte FIT-Datei bereit (Download).
- **Original markieren**: setzt „⚠ Datenfehler – “ vor den Namen (umkehrbar).
- **Aus Rekorden ausschließen**: nimmt die Aktivität aus den Bestwerten/Rekorden (`POST /record/exclusions`), die Aktivität selbst bleibt unberührt; jederzeit aufhebbar.
- **Original ersetzen**: löscht die Aktivität in OpenAthlete und importiert die reparierte FIT (`POST /activity-import/fit`). Mit Bestätigungsdialog und Protokoll (`data/aenderungen.log`).

Was der FIT-Doctor **nicht** tut: ohne Klick etwas verändern. Der Scan ist rein lesend.

## Einrichten (Unraid + Docker Compose Manager)

1. Container ins OpenAthlete-Netz hängen (siehe `examples/docker-compose.unraid.yml`), damit `http://api:3000` erreichbar ist:

   ```yaml
   services:
     fit-doctor:
       image: ghcr.io/schwaxi/openathlete-fit-doctor:edge
       container_name: fit-doctor
       ports:
         - "8098:8080"
       environment:
         OA_API_URL: http://api:3000
         DATA_DIR: /data
       volumes:
         - /mnt/user/appdata/fit-doctor/data:/data
       networks:
         - openathlete-network
       restart: unless-stopped

   networks:
     openathlete-network:
       external: true
       name: openathlete_openathlete-network
   ```

2. `http://<NAS-IP>:8098` öffnen und mit dem OpenAthlete-Konto anmelden.
3. „Nur neue prüfen“ klicken (erster Lauf: je nach Anzahl der Aktivitäten einige Minuten).

### Einstellungen (`/data/config.json`)

| Schlüssel | Bedeutung |
|---|---|
| `hrMax` | Maximalpuls in bpm. `0` (Standard) = Regel „über Maximalpuls“ aus. Nach Änderung einmal „Alles neu prüfen“. |
| `markPrefix` | Text, den „Original markieren“ vor den Namen setzt (Standard `⚠ Datenfehler – `). |

### Daten im Volume `/data`

| Datei | Inhalt |
|---|---|
| `scan.json` | Scan-Cache: Aktivitäten mit Befunden, Ampel, Markierung/Ausschluss/Ersetzt-Status |
| `config.json` | Einstellungen |
| `repaired/repaired-<eventId>.fit` | zuletzt gerechnete reparierte FIT je Aktivität |
| `aenderungen.log` | Protokoll aller Änderungen (Markieren, Ausschließen, Ersetzen) mit Zeit |

## Gut zu wissen

- **Garmin-Sync**: Aktivitäten, die über den Garmin-Provider kommen, könnten nach einem „Original löschen“ beim nächsten Sync wieder auftauchen, weil sie in Garmin Connect noch existieren. Wer die Garmin-Seite sauber halten will: reparierte FIT herunterladen, in Garmin Connect hochladen, alte Aktivität dort löschen – OpenAthlete zieht die korrigierte Version nachher selbst nach. „Ersetzen“ in OpenAthlete ist für Aktivitäten ohne Rück-Sync (z. B. manuell hochgeladene) gedacht.
- **Gleiche Startzeit**: OpenAthlete lehnt eine zweite Aktivität mit derselben Startzeit ab (`409 FIT_DUPLICATE_TIME`). Deshalb löscht „Ersetzen“ zuerst und importiert dann. Schlägt der Import fehl, steht die reparierte Datei unter `/api/activity/<id>/repaired.fit` weiter bereit.
- **Ausschließen** betrifft die Rekorde/Bestwerte (`record/exclusions` in OpenAthlete), nicht die Anzeige der Aktivität.
- Der Scan lädt je Aktivität die von OpenAthlete aus den Streams erzeugte FIT (`GET /event/:id/fit`) – was OpenAthlete gespeichert hat, wird also geprüft, nicht das Original auf der Uhr.

## Entwicklung

```
npm install
npm run check      # Syntaxprüfung aller Dateien
npm start          # Server auf :8080 (OA_API_URL, DATA_DIR per Umgebung)
```

`app/fit-io.js` und `app/clean-edit.js` sind Kopien aus der FIT-Werkstatt (`js/fit-io.js`, `js/modules/clean-edit.js`);
`app/public/werkstatt/` ist ebenfalls eine Kopie (index.html, css/, js/) der FIT-Werkstatt mit einem zusätzlichen
`?fit=<url>&embed=1&ch=&t0=&t1=`-Lader und `postMessage`-Ansichtsnachführung (`fd-view`) in `js/modules/clean-ui.js` sowie Embed-CSS in
`index.html`. Änderungen gehören in die Werkstatt und werden hierher übertragen.

## API des FIT-Doctors (für Skripte)

| Methode | Pfad | Zweck |
|---|---|---|
| POST | `/api/login` | `{email, password}` → Sitzungscookie |
| GET | `/api/status` | Scan-Fortschritt, Cache-Zusammenfassung, Einstellungen |
| POST | `/api/scan` | `{mode: "new" \| "all"}` – Scan starten |
| POST | `/api/scan/stop` | Scan abbrechen |
| GET | `/api/activities?level=flagged\|serious\|all&sport=RUNNING&kinds=spike,flat&q=…` | Liste (Facetten: `facets.sports`, `facets.kinds`); `kinds` fehlt = alle Fehlerarten |
| GET | `/api/activity/:id` | Detail inkl. Befunde |
| GET | `/api/activity/:id/fit` | Original-FIT (für den Werkstatt-Viewer) |
| POST | `/api/activity/:id/repair` | Vorschau der Reparatur rechnen (legt die FIT ab) |
| GET | `/api/activity/:id/repaired.fit` | reparierte FIT herunterladen |
| POST | `/api/activity/:id/mark` | `{on: true\|false}` – Namen markieren |
| POST | `/api/activity/:id/exclude` | aus Rekorden ausschließen (`{type?}` optional ein Rekordtyp) |
| DELETE | `/api/activity/:id/exclude` | Ausschluss aufheben |
| POST | `/api/activity/:id/replace` | `{confirm: true}` – Original löschen + reparierte FIT importieren |
| PUT | `/api/config` | `{hrMax?, markPrefix?}` |

## Lizenz

MIT
## Aktivität in Garmin ersetzen

- Der Doctor spricht dafür das **garmin-gateway** an (`POST /v1/accounts/{konto}/activities/{id}/replace?mode=import`): alte Garmin-Aktivität löschen, reparierte FIT per `import_activity` hochladen – Import **ohne Weitergabe an Dritte** (Strava & Co. bekommen nichts Neues).
- Env in fit-doctor: `GARMIN_GATEWAY_URL` (z. B. `http://garmin-gateway:8080`), `GARMIN_GATEWAY_TOKEN` (Gateway-Token), optional `GARMIN_GATEWAY_ACCOUNT` (Standard `default`). Ohne diese Variablen bleibt der Knopf ausgeblendet.
- Knopf „In Garmin ersetzen (löschen + importieren)“ im Detail: `GET /api/activity/<id>/garmin-match` sucht die passende Garmin-Aktivität über die Startzeit (±10 min, aus `?startDate=&endDate=` beim Gateway); Bestätigung zeigt ID/Name/Distanz/Zeitabstand; ohne Treffer kann man die Garmin-ID von Hand eingeben. `POST /api/activity/<id>/garmin-replace {garminId}` löscht + lädt hoch, setzt `garminReplaced` und hakt den Rollout-Schritt „Garmin“ ab.

## Maximalpuls & HF-Filter

- **Maximalpuls (bpm)** in der Scan-Karte: Werte darüber werden als Fehlerart „Über Maximalpuls“ (🔴, Reparaturvorschlag „entfernt“) gemeldet. Nach dem Speichern fragt der Doctor, ob „Alles neu prüfen“ startet (nötig, damit die Regel greift).
- **HF max ≥**-Feld in der Filterzeile: filtert die Liste auf Aktivitäten, deren höchster Puls (`hrMaxSeen` im Scan-Cache) mindestens dem Wert entspricht (z. B. 180). Braucht keinen erneuten Scan für andere Schwellen – aber einmal „Alles neu prüfen“ nach dem Update, damit `hrMaxSeen` gefüllt ist. In der Liste steht der Wert als Flag „HF max 183“.

## HF-Sprung ohne Tempowechsel (alte Brustgurte)

- Neue Fehlerart `hrstep` (gelb, „HF-Sprung ohne Tempowechsel“): Median der 20 s davor und danach unterscheidet sich um ≥ 20 bpm, der Übergang passiert in ≤ 12 s, und Tempo (Geschwindigkeit ±max(0,8 km/h; 8 %)) sowie Steigung (≤ 2,5 Prozentpunkte) bleiben gleich. Reparaturvorschlag: interpolieren über das markierte Fenster (±20 s).
- Regeln in `app/clean-edit.js` (`HR_STEP`) – dieselbe Datei liegt in der Werkstatt-Kopie (`app/public/werkstatt/js/modules/clean-edit.js`), Label in `findings.js`, `app.js` und `i18n.js`.

## Karte

- Die Landkarte der Werkstatt (Reiter „Lücken füllen“ und „Multisport“) nutzt Leaflet 1.9.4 **lokal** (`app/public/werkstatt/vendor/leaflet/`) – kein CDN nötig. Kartenkacheln kommen von OpenStreetMap (`tile.openstreetmap.org`); sind sie nicht erreichbar (Internet/DNS-Filter), erscheint ein Hinweis über der Karte.
- Karte wird nach dem Einblenden/Reiterwechsel neu vermessen (`invalidateSize`), damit sie nicht leer bleibt.

