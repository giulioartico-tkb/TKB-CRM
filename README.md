# CRM Tekne Bio

CRM per condomini, amministratori, impianti, incontri e task, con registrazione degli incontri **a voce**.
Gira a **costo zero**:

| Pezzo | Servizio | Costo |
|---|---|---|
| Pagine dell'app | Cloudflare Pages (piano Free) | 0 € |
| Database, accessi, aggiornamenti in tempo reale | Supabase (piano Free) | 0 € |
| Dettatura | riconoscimento vocale del browser (Chrome, Edge, Safari) | 0 € |
| Intelligenza artificiale | NVIDIA Nemotron 3.5 Lightning (prova gratuita) oppure Claude di Anthropic con tetto di spesa | 0 € con NVIDIA |

Struttura del progetto:

```
public/           l'app (si pubblica così com'è, niente da compilare)
  index.html
  config.js       ← qui vanno indirizzo e chiave pubblica di Supabase
supabase/
  schema.sql      ← tabelle e permessi, da eseguire una volta
```

---

## Messa online, passo per passo (circa 20 minuti)

### 1. Il repository GitHub
Tieni il repository **privato**. Se non l'ha già fatto Claude, crea un repository (es. `tekne-crm`) e carica questi file.

### 2. Il database su Supabase
1. Vai su <https://supabase.com>, accedi e premi **New project**.
   Nome `tekne-crm`, password del database (salvala), **Region: Central EU (Frankfurt)**. Piano **Free**.
2. Apri **SQL Editor → New query**. Incolla tutto il contenuto di `supabase/schema.sql`.
3. In fondo al file c'è già l'email del Gestore (giulio.artico@teknesco.it) con il nome `Artico`, quello che compare come referente sulle schede.
4. Premi **Run**. Deve comparire "Success".

### 3. Gli accessi
1. **Authentication → Sign In / Providers → Email**: lascia attivo *Email*. Disattiva **Allow new users to sign up**, così entra solo chi crei tu.
2. **Authentication → Users → Add user → Create new user**: inserisci la tua email e una password, spunta **Auto Confirm User**.
3. **Project Settings → API** (o *Data API*): copia **Project URL** e la chiave **anon public**.
4. Apri `public/config.js` e incolla i due valori al posto dei segnaposto. Salva e carica il file sul repository.

> La chiave *anon public* è fatta per stare nel browser. I dati sono protetti dalle regole del database: ogni referente legge e modifica solo le proprie schede, e chi non è nel team non vede nulla.
> **Non** usare mai la chiave *service_role* in questo file.

### 4. La pubblicazione su Cloudflare Pages
1. Vai su <https://dash.cloudflare.com> (account gratuito) → **Workers & Pages → Create → Pages → Connect to Git**.
2. Scegli il repository `tekne-crm`.
3. Impostazioni di build:
   - Framework preset: **None**
   - Build command: *(vuoto)*
   - Build output directory: **public**
4. **Save and Deploy**. Dopo un minuto l'app è online su `https://tekne-crm.pages.dev` (o simile).
   Ogni modifica caricata su GitHub viene pubblicata da sola.

### 5. Primo accesso e importazione dei dati
1. Apri l'indirizzo dell'app ed entra con la tua email e password.
2. Vai in **Team e impostazioni → Importa i dati** e carica il file JSON:
   - **consigliato:** il backup della versione su Claude. Lì apri *Team e impostazioni → Copia backup*, incolla il testo nel riquadro "Oppure incolla il testo del backup" e premi **Importa**. Così porti anche le modifiche fatte nel frattempo;
   - oppure il file iniziale ricavato dall'Excel (`tekne-crm-dati-iniziali.json`, consegnato a parte e **non** da mettere su GitHub).

### 6. Aggiungere i colleghi
1. Nell'app: **Team e impostazioni → Team** → nome (es. `Bonalumi`, uguale a quello sulle schede), email, ruolo.
2. In Supabase: **Authentication → Users → Add user** con la stessa email, una password provvisoria e *Auto Confirm User*.
3. Il collega entra e cambia la password da *Team e impostazioni → La mia password*.

| Ruolo | Cosa vede e modifica |
|---|---|
| Referente | i propri condomini, incontri, task, offerte e crediti; anagrafica amministratori e partner condivisa |
| Responsabile | tutto |
| Gestore | tutto, e gestisce il team |

---

## L'assistente: racconta cosa è successo
Il CRM si basa sugli **eventi**: incontri, sopralluoghi, telefonate, email, messaggi, assemblee, interventi, offerte, contratti, note; ognuno legato a condomini, impianti e amministratore, con l'area (commerciale o gestione impianti).

In **Oggi** scrivi o detti nella casella **"Cosa è successo?"** e premi **Registra** (o usa il pulsante Registra al centro della barra sul telefono). L'assistente capisce il tipo di evento, il condominio e l'impianto, l'amministratore e le persone, cosa è stato detto, i cambi (fase con il motivo di acquisizione o perdita, dati dell'impianto, contratti), le task con urgenza e durata e gli appuntamenti da fissare. Poi mostra la **scheda "Controlla e conferma"**: i nomi incerti sono evidenziati in arancione con la domanda "Hai detto X: è Y?", tutto si può correggere; con **Conferma** l'evento entra nella storia, le task vanno in agenda e gli appuntamenti anche in Google Calendar.

**Email**: quando la posta viene letta (all'apertura se Google è collegato, o da Task → Posta) l'assistente elabora le email nuove degli ultimi 7 giorni da amministratori e fornitori del CRM (fino a 10 per volta) e prepara le **proposte**, che trovi in Oggi e in Posta da rivedere e confermare con la stessa scheda.

**Racconto verticale**: la scheda di ogni condominio è una linea del tempo da scorrere, con in cima l'iter di acquisizione (Prospect → Sopralluogo → Offerta → In assemblea → Cliente / Perso, con le date), "A che punto siamo", gli impianti (toccandone uno si vedono solo i suoi eventi) e i filtri Commerciale/Gestione; poi "In programma" e la storia mese per mese. La scheda del cliente racconta allo stesso modo tutti i suoi condomini, con acquisiti e persi e i motivi.

**Come funziona e quanto costa.** Il racconto va alla Edge Function `incontro-ai` del vostro Supabase (codice in `supabase/functions/incontro-ai`), che lo manda all'API Anthropic. La chiave API sta solo nei segreti di Supabase, mai nel telefono; la funzione risponde solo ai membri del team. Costo indicativo: circa 0,2–0,5 centesimi di dollaro a racconto o email con Haiku, 3–5 con Sonnet (si sceglie in Impostazioni), scalati dal credito API Anthropic, che è separato dall'abbonamento a Claude. **Tetto di spesa**: in Impostazioni → Registrazione con AI (predefinito 10 $ al mese per tutto il team); la funzione conta i costi stimati e oltre il tetto si ferma fino al mese dopo. Conviene impostare anche un limite nella Console Anthropic.

**Attivazione (una volta sola):**
1. console.anthropic.com → *Billing*: compra crediti (minimo circa 5 $); *Limits*: imposta un tetto mensile; *API Keys → Create Key*.
2. Supabase → progetto TKB-CRM → *Edge Functions → Secrets → Add new secret*: nome `ANTHROPIC_API_KEY`, valore la chiave.
3. CRM → *Impostazioni → Registrazione con AI → Verifica collegamento*: deve dire "Attiva".

Per aggiornare la funzione: Supabase → *Edge Functions → incontro-ai → Code*, incolla il nuovo `index.ts` e premi *Deploy*.

## Registrazione audio degli incontri e briefing (v4)

**Registrare un incontro.** Si registra con l'app del telefono (Memo Vocali su iPhone, Registratore su Android), che continua anche a schermo spento. A fine incontro: scheda dell'incontro → **Racconta l'incontro** → **Da registrazione audio** → scegli il file. Il CRM:
1. manda il file alla funzione `trascrivi`, che lo passa in streaming ad AssemblyAI (server in UE). **L'audio non viene salvato nel CRM**;
2. trascrive con il riconoscimento di chi parla e con le **parole chiave prese dal CRM**: studio e persone dell'amministratore, condomini, indirizzi, marche e manutentori degli impianti, fornitori, colleghi e sigle (fino a 1.000 voci);
3. mette il testo nel racconto; lo controlli e premi **Elabora**;
4. l'assistente scrive resoconto, task e appuntamenti usando anche la **storia del cliente**, e mostra la scheda **Controlla e conferma**: nulla entra nel database senza la tua conferma.

Appena il testo è arrivato nel CRM, audio e trascrizione vengono cancellati da AssemblyAI. La trascrizione prosegue anche se chiudi il dialogo: riaprendo il racconto dello stesso incontro riprende da sola.

**Briefing.** Nella scheda di un incontro, **📋 Briefing** prepara un riassunto da leggere prima di andare: chi incontri, a che punto siamo, ultimi contatti, impegni aperti (con le task scadute), impianti e contratti, punti da toccare. Lo controlli e premi **Salva nella scheda**.

**Da dove viene il contesto: niente indice separato.** I dati del CRM sono già ordinati (condomini, amministratori, impianti, incontri, task, offerte, commesse) e sempre aggiornati in Supabase. Per ogni incontro l'app ricava al momento il **dossier** del cliente: amministratore e suoi condomini, impianti e contratti, offerte e task aperte, appuntamenti in programma, ultimi 12 contatti (i 3 più recenti con il resoconto) e note di storia. È più preciso e più economico di una ricerca per somiglianza (RAG con embedding), che servirà solo se un domani si vorrà cercare per argomento in tutta la posta e in tutti i resoconti.

**Attivazione (una volta sola):**
1. Crea un account su assemblyai.com, aggiungi credito e copia la chiave API. Costo: circa 0,28 $ per ora di audio (trascrizione 0,21 + parole chiave 0,05 + chi parla 0,02).
2. Supabase → *Edge Functions → Secrets*: aggiungi `ASSEMBLYAI_API_KEY`.
3. Supabase → *Edge Functions → Deploy a new function*: nome `trascrivi`, incolla `supabase/functions/trascrivi/index.ts`, lascia attivo **Verify JWT**.
4. Aggiorna `incontro-ai` incollando il nuovo `supabase/functions/incontro-ai/index.ts` (v4).
5. I costi della trascrizione entrano nel **tetto di spesa** (Impostazioni → Registrazione con AI): con 5 tecnici e 2 ore al giorno servono circa 60 $ al mese.

**Da sapere:**
- Formati: m4a, mp3, wav, aac, ogg, opus, amr, 3gp, webm, mp4. Fino a 500 MB, ma il caricamento passa da una funzione con un tempo massimo: per registrazioni lunghe meglio caricare con il WiFi. Memo Vocali in qualità "Compressa" pesa poco.
- Con NVIDIA come motore dell'AI la chiave gratuita di build.nvidia.com è pensata per prove: per l'uso quotidiano con conversazioni dei clienti conviene un accesso a pagamento o Claude.
- Avvisa sempre i presenti prima di registrare.

## Registrare un incontro passo passo, senza AI
Dalla pagina di registrazione, **Passo passo, senza AI** apre la procedura in 6 passi che funziona anche senza crediti:

1. **Chi**: dici il nome ("Gaione") e tocchi lo studio giusto tra quelli proposti, oppure "Nuovo".
2. **Condomini**: tocchi quelli dell'amministratore o li dici a voce ("Murcarolo 30 e Des Geneys"); quelli nuovi si aggiungono scrivendoli.
3. **Cosa vi siete detti**, per ogni condominio. Racconti e l'app riconosce da sola:
   - impianto, combustibile, potenza, manutentore, contratto in essere e scadenza ("centrale a metano da 350 kW con DOMA, contratto IREN che scade a giugno 2027");
   - servizi da proporre: FC, SE, RQ, PdC… ("effe ci" diventa FC);
   - la fase (sopralluogo, assemblea, firmato, non interessato).
4. **Task**: una frase per ogni cosa da fare, con la scadenza se c'è ("fare offerta FC per Murcarolo entro venerdì", "mandare estratto conto entro fine mese"). Ogni pausa crea una task, con condominio e tipologia proposti.
5. **Prossimo passo**: "ci rivediamo il 15 gennaio alle 10" va in agenda.
6. **Riepilogo**: il resoconto è già scritto con quello che hai detto. Lo correggi se serve e premi **Salva tutto**.

Le date si capiscono così: oggi, domani, lunedì… domenica, fine settimana, settimana prossima, fine mese, tra 2 settimane, il 15 gennaio, 15/1, entro il 20.

**Browser:** la dettatura funziona in Chrome, Edge e Safari. In Chrome la voce viene trascritta tramite i server di Google, senza costi.

---

## Google: posta e calendario
Ognuno collega il proprio account teknesco.it (Impostazioni → Google, oppure Task → Posta → **Collega Google**). L'accesso dura un'ora per volta ed è rinnovato con un tocco; nessuna password o chiave segreta viene salvata nel CRM.

- **Posta** (Task → Posta): email degli ultimi 21 giorni da amministratori e fornitori, riconosciuti dall'indirizzo o dal dominio dello studio indicati nella loro scheda. Per ognuna: **Crea task** (titolo, amministratore, condominio e scadenza proposti), **Promemoria** (task con giorno e ora e, se attivo, un avviso in Google Calendar), **Gmail**, **Ignora**. Il CRM legge soltanto: non invia e non cancella, e conserva solo mittente e oggetto delle email gestite.
- **Appuntamenti → Google Calendar**: quelli in cui sei referente vengono creati nel tuo calendario e aggiornati o cancellati quando li modifichi nel CRM. "Invia ora gli appuntamenti futuri" manda quelli già esistenti.
- **Impegni Google in Agenda**: compaiono in grigio e Ripianifica colloca le task attorno a loro.

**Configurazione (già fatta per Tekne Bio):** progetto Google Cloud "GE-CRM" (ge-crm-516717, organizzazione teknespa.it) con Gmail API e Google Calendar API, schermata di consenso **interna** (solo account teknesco.it), client OAuth di tipo "Applicazione web" con origine `https://tkb-crm.pages.dev`; il suo *Client ID* (pubblico) va in `public/config.js` come `googleClientId`.

## Mappa
A schermo intero, pensata per telefono e computer:
- **Cerca** in alto: condomini, vie, amministratori, manutentori (anche senza accenti, più parole insieme). Se non c'è in anagrafica, *Cerca l'indirizzo* lo trova su OpenStreetMap.
- Toccando un risultato o un segnaposto si apre la **scheda del luogo** (sul telefono dal basso, sul computer a sinistra): fase, amministratore, distanza da te, impianti, task aperte e i pulsanti **Google Maps** e **Waze** che avviano la navigazione (su iPhone anche Mappe), più Pianifica, Racconta, Scheda e Chiama.
- **La mia posizione** (freccia): mostra dove sei e, a casella di ricerca vuota, i condomini **vicino a te**.
- **Filtri** (icona accanto alla ricerca): fasi, manutentori, amministratori, solo con task aperte.
- **Giro del giorno**: tappe con navigazione per ciascuna, percorso completo in Google Maps, condomini vicini al giro e posizioni da sistemare.
- Anche nelle schede di condominio e amministratore c'è **Portami lì**.

## Urgenza, complessità e pianificazione
Ogni task ha un'**urgenza** (Alta, Media, Bassa) e una **complessità** (Piccola ~1 h, Media ~3 h, Grande ~1 giorno) oppure le ore stimate. Il CRM le propone da solo leggendo il testo ("urgente", "guasto", "offerta RQ"…), e si possono cambiare nella task o durante la registrazione a voce.

La sezione **Pianificazione** è una settimana a orari, come Google Calendar:
- ogni task occupa uno o più **blocchi di ore** nei giorni in cui verrà fatta; gli appuntamenti compaiono con il bordo blu;
- **trascina** un blocco per spostarlo, **tira il bordo in basso** per allungarlo, **cliccalo** per aprire la task;
- **trascina su uno spazio vuoto** (o premi "Nuovo blocco") per creare un blocco: lavoro su una task esistente, nuova task o appuntamento;
- le task senza orario sono nella colonna **Da collocare**: trascinale nel calendario oppure premi **Ripianifica**, che le colloca da solo negli spazi liberi dell'orario di lavoro, attorno agli appuntamenti e nel limite di ore giornaliere per le task (Team e impostazioni). Prima le task scadute, poi per scadenza; l'urgenza alta conta come se la scadenza fosse 2 giorni prima, quella bassa 3 giorni dopo. Le task spostate a mano restano dove le hai messe;
- in rosso le task il cui ultimo blocco cade dopo la scadenza;
- **Efficacia del lavoro**: task completate, percentuale entro la scadenza e entro il primo piano, ritardo medio, ore smaltite rispetto a quelle disponibili.
Nel **Calendario** mensile ogni giorno mostra le ore di task in programma.

## Come è organizzata
Quattro sezioni: **Home**, **Agenda** (Lista, Settimana, Mese, Task), **Clienti** (Condomini, Amministratori, Fornitori, Numeri) e **Mappa**.

La **Home** ha due parti:
- i **riquadri** Agenda, Task, Clienti, Mappa (e Posta se Google è collegato), ognuno con il dato che conta adesso (prossimo appuntamento, task scadute, condomini, giro di oggi);
- la **conversazione con l'assistente**: in basso scrivi o detti cosa è successo; sopra trovi quello che hai raccontato e cosa è stato registrato, il punto della giornata, le mail da rivedere, gli incontri senza resoconto e le task scadute.

**Profilo**: al primo avvio su ogni dispositivo l'app chiede chi sei (nome e cognome); resta salvato sul dispositivo. Toccando l'avatar trovi il filtro per referente, Impostazioni, **Cambia profilo** ed Esci.

Sul computer il menu è una barra in alto, con **Racconta** a destra.

## L'AI: NVIDIA gratuita o Claude
La funzione `incontro-ai` (v3) può usare due motori:
- **NVIDIA Nemotron 3.5 Lightning** (`nvidia/nemotron-3.5-lightning-30b-a3b` su `https://integrate.api.nvidia.com/v1`, compatibile OpenAI): gratuito nella prova di build.nvidia.com, circa 40 richieste al minuto, per sviluppo e prove. Serve il segreto **`NVIDIA_API_KEY`** (la chiave che inizia con `nvapi-`).
- **Claude** di Anthropic: a consumo, segreto `ANTHROPIC_API_KEY`, con il tetto di spesa.

I segreti si aggiungono in Supabase → Edge Functions → **Secrets**. Se c'è la chiave NVIDIA si usa NVIDIA; con entrambe si sceglie in Impostazioni → Registrazione con AI → *Motore*. "Ragiona di più" attiva il ragionamento del modello (più lento).

## Il portale del supervisore (solo lettura)
Per far vedere l'andamento al tuo responsabile senza che possa modificare nulla:
1. una volta sola, in Supabase → **SQL Editor**, esegui `supabase/migrazione-supervisore.sql` (aggiunge il ruolo e i permessi);
2. in Supabase → Authentication → **Add user** crea il suo accesso (email e password le scegli tu o lui);
3. nel CRM → Impostazioni → Team aggiungilo con ruolo **Supervisore**.

Lui vede una pagina iniziale con lo stato delle attività (task aperte e scadute, appuntamenti, condomini per fase, ultimi eventi) e può entrare in Agenda, Clienti e Mappa, ma senza pulsanti per modificare: il database stesso glielo impedisce. Su task, eventi, condomini e amministratori può lasciare **commenti**; tu li trovi nella conversazione della Home e rispondi da lì.

**Cosa non vede**: la posta e i consumi dell'assistente, sempre; le schede che segni con **Nascondi al supervisore** (lucchetto nella scheda di condominio ed evento, casella nelle schede di task e offerta; nascondendo un condominio si nascondono anche i suoi eventi, task e offerte); le sezioni che escludi in Impostazioni → *Cosa vede il supervisore* (Offerte, Crediti, Fornitori).

## Sul telefono
Niente barra in basso: dalla Home si entra nelle sezioni toccando i riquadri, e in alto a sinistra c'è sempre la freccia per tornare indietro. Nelle altre pagine il **microfono** fluttuante in basso a destra apre il racconto. L'Agenda si apre sulla **Lista**; nell'Agenda: tocca un blocco per aprirlo, **tienilo premuto e trascinalo** per spostarlo.

## Da sapere sul piano gratuito
- **Supabase** mette in pausa un progetto Free se resta inutilizzato per una settimana. Con un uso quotidiano non succede; se capita, i dati restano e lo riattivi dal pannello con *Resume project*.
- Il piano Free di Supabase **non fa backup scaricabili**. Una volta al mese premi **Copia backup** nell'app e salva il testo in un file.
- **Cloudflare Pages** Free: 500 pubblicazioni al mese, traffico illimitato.
- I dati degli amministratori sono dati personali: il database sta in UE (Francoforte) e solo il team vi accede.

## Prossimi passi possibili
- Collegamento Gmail (email degli amministratori → task) e Google Calendar: gratuiti, richiedono un progetto su Google Cloud.
- Dominio personalizzato (es. `crm.teknebio.it`) da Cloudflare Pages → Custom domains.
