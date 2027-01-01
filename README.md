# Budget

Gemeinsame Monatsbudgets in CHF für mehrere Personen. Läuft im Browser und als installierbare App auf Android, auch offline. Abgeglichen wird über ein privates Git-Repo auf GitHub.

- Jedes Budget hat ein Monatsziel und ein eigenes **Konto**. Am Monatsende kommt der Rest aufs Konto, Überzogenes wird abgezogen.
- Ein neues Monatsziel gilt ab dem laufenden Monat. Frühere Monate bleiben unverändert.
- Dieses Repo enthält nur die App. Budgets und Ausgaben liegen im privaten Daten-Repo, der Zugriffstoken nur auf dem jeweiligen Gerät.

## Einrichten

1. Auf GitHub ein **privates** Repo `budgetapp-data` mit README anlegen (Branch `main`).
2. Pro Gerät einen [Fine-grained Token](https://github.com/settings/personal-access-tokens/new) erstellen:
   - *Repository access*: «Only select repositories» → nur `budgetapp-data`
   - *Permissions* → *Repository permissions* → *Contents*: **Read and write**
3. Die App öffnen und Name, Repo (`konto/budgetapp-data`) und Token eintragen.
4. Auf Android in Chrome: Menü ⋮ → «Zum Startbildschirm hinzufügen» → «Installieren».

Weitere Personen brauchen kein GitHub-Konto. Wem das Daten-Repo gehört, erstellt auch für ihre Geräte je einen Token. Geht ein Gerät verloren, genügt es, dessen Token zu löschen.

Ist das Daten-Repo öffentlich, verweigert die App den Abgleich. Geprüft wird beim Start, beim Speichern der Einstellungen und vor jedem Senden.

Vor dem Weitergeben eines Geräts: Einstellungen → «Abmelden und Daten löschen». Das entfernt Token, Budgets und Ausgaben vom Gerät, das Daten-Repo bleibt unverändert. Den Token danach auch auf GitHub löschen.

Beim Wechsel zu einem anderen Daten-Repo entfernt die App nach Rückfrage die Daten des bisherigen vom Gerät. Was noch nicht synchronisiert ist, geht dabei verloren und landet nicht im neuen Repo.

## Konflikte

Jede Ausgabe ist eine eigene Datei, neue Ausgaben kommen sich also nie in die Quere. Änderungen an verschiedenen Feldern werden zusammengeführt, Bearbeiten gewinnt gegen Löschen. Nur wenn zwei Personen dasselbe Feld verschieden ändern, fragt die App, welche Version gilt.

## Daten-Repo

```
budgets/<id>.json             Name, Startmonat, Monatsziele (je mit Startmonat), Archivierungsmonat
expenses/<jjjj-mm>/<id>.json  eine Ausgabe
```

Beträge sind ganze Rappen. Der Kontostand wird nie gespeichert, sondern immer aus Zielen und Ausgaben berechnet.

## Entwickeln

Keine Abhängigkeiten, kein Build. GitHub Pages liefert `docs/` direkt aus.

```
npm start        # http://localhost:8080
npm test
npm run stamp    # nach jeder Änderung in docs/, sonst erhalten installierte Apps kein Update
```
