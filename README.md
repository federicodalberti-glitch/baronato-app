# Baronato – app chiusura serale e fatture

App web installabile (PWA) per lo staff del Baronato Quattro Bellezze APS.

- `index.html`: chiusura serale (foto dello scontrino POS, contanti, staff, spese, fondo cassa, controlli automatici, archivio).
- `admin.html`: fatture e pagamenti, solo per gli amministratori.
- I dati **non** stanno in questo repository: vanno in un Foglio Google tramite lo script in `apps-script/Code.gs`.

## Installazione del backend (una volta sola, circa 10 minuti)

1. Su Google Drive crea un Foglio Google vuoto, per esempio "Baronato archivio".
2. Nel Foglio apri **Estensioni → Apps Script**.
3. Cancella il codice di esempio e incolla tutto il contenuto di `apps-script/Code.gs`. Salva.
4. A sinistra, accanto a **Servizi**, premi **+**, scegli **Drive API** e premi **Aggiungi**.
5. In alto scegli la funzione `setup` e premi **Esegui**. Google chiede le autorizzazioni: accetta (è il tuo script).
   Nel Foglio compaiono le schede Utenti, Chiusure, Log, Movimenti, Sessioni. In **Utenti** trovi i PIN generati: cambiali o aggiungi persone (ruolo `staff` o `admin`, attivo `SI`).
6. Premi **Esegui il deployment → Nuovo deployment**, tipo **App web**.
   - Esegui come: **Me**
   - Chi ha accesso: **Chiunque**
   Premi **Esegui il deployment** e copia l'**URL dell'app web** (finisce con `/exec`).
7. Manda l'URL a chi gestisce il codice: va scritto in `config.js`.

Quando lo script cambia: incolla il nuovo `Code.gs`, poi **Esegui il deployment → Gestisci deployment → modifica (matita) → Versione: Nuova versione → Esegui il deployment**. L'URL resta lo stesso.

## Installazione sul telefono

- **iPhone**: apri il link in Safari → tasto Condividi → **Aggiungi alla schermata Home**.
- **Android**: apri il link in Chrome → menu ⋮ → **Installa app** (o "Aggiungi a schermata Home").

## Sicurezza

- Si entra con nome e PIN personale. Per togliere l'accesso a qualcuno metti `NO` nella colonna `attivo` del foglio Utenti.
- Il link dell'app e l'URL dello script si possono condividere solo con lo staff: chi li ha deve comunque conoscere un PIN.
- Lo staff vede in archivio solo le ultime 45 serate; gli amministratori vedono tutto.
