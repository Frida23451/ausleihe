# Geräteausleihe

Webanwendung zur Erfassung von Geräten, Ausleihen, Rückgaben und bestätigten Übergaben. Die Datenbank ist SQLite; sie wird im persistenten Ordner `data/` gespeichert.

## Ablauf

1. Die Verwaltung öffnet `/admin` (HTTP-Basic-Auth: Benutzer `admin`, Passwort aus `ADMIN_PASSWORD`) und erfasst ein Gerät.
2. Für jedes Gerät wird ein zufälliger, eindeutiger QR-Code erzeugt. In der Geräteliste kann er als PNG heruntergeladen und am Gerät angebracht werden.
3. Beim Scan öffnet sich die Geräteseite. Die ausleihende Person trägt Name und voraussichtliches Rückgabedatum ein. Beginn der Ausleihe wird automatisch gespeichert.
4. Bei einer Weitergabe startet die aktuelle ausleihende Person die Übergabe. Die neue Person scannt denselben QR-Code und bestätigt sie. Erst dann wechselt die verantwortliche Person; Ausleihbeginn und Rückgabefrist bleiben erhalten.
5. Bei Rückgabe bestätigt die aktuelle ausleihende Person ihren Namen und den Zustand des Geräts. Der tatsächliche Rückgabezeitpunkt wird separat gespeichert.
6. In der Verwaltung lassen sich Gerätename und Inventarnummer bearbeiten. Nicht ausgeliehene Geräte können archiviert und später wiederhergestellt werden. Beim Archivieren wird der QR-Code deaktiviert; Ausleih- und Übergabeverlauf bleiben erhalten.

## Betrieb

Für Zugriff über das Internet wird ein Server mit Docker benötigt, dazu eine Domain und HTTPS (z. B. über einen vorgeschalteten Reverse-Proxy). Der QR-Code enthält die Adresse unter `PUBLIC_BASE_URL`; sie muss von den Mobiltelefonen erreichbar sein. Auf Render kann `PUBLIC_BASE_URL` leer bleiben: Die App verwendet automatisch Render's `RENDER_EXTERNAL_URL`. Die Anwendung ist für einen einzelnen App-Container mit SQLite ausgelegt.

1. `.env.example` nach `.env` kopieren.
2. `PUBLIC_BASE_URL` auf die spätere HTTPS-Adresse setzen, z. B. `https://geraete.example.de`. Auf Render wird die Adresse automatisch erkannt; dort ist diese Variable optional.
3. `ADMIN_PASSWORD` durch ein langes, zufälliges Passwort ersetzen (mindestens 16 Zeichen).
4. `docker compose up -d --build` ausführen.
5. Den Reverse-Proxy auf Port 3000 des App-Containers konfigurieren. TLS ist für öffentlich erreichbare Nutzung erforderlich.

Das Docker-Volume `app-data` enthält die Datenbank und muss dauerhaft gespeichert sowie regelmäßig gesichert werden. Die QR-Codes sind nicht als Zugriffsschutz gedacht: Wer einen QR-Code fotografiert, kann die zugehörige Geräteseite öffnen. Namen werden dort nicht angezeigt, sondern nur im passwortgeschützten Verwaltungsbereich. Die Eingabe eines Namens bestätigt keine geprüfte Identität; falls eine verbindliche Identitätsprüfung nötig ist, sollte später die Firmenanmeldung (SSO) integriert werden.

## Lokal testen

Node.js 20 oder neuer installieren, dann `npm install` und `npm test` ausführen. Für den lokalen Server `PUBLIC_BASE_URL=http://localhost:3000` sowie ein `ADMIN_PASSWORD` mit mindestens 16 Zeichen setzen und `npm start` starten. Unter Windows können Umgebungsvariablen in PowerShell z. B. mit `$env:PUBLIC_BASE_URL = "http://localhost:3000"` gesetzt werden.
