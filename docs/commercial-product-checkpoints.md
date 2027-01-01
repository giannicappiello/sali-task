# Checkpoint commerciali: aggregati prodotti

Prima fase, deliberatamente **non** una nuova automazione di invio. È disattivata finché il backend non riceve `COMMERCIAL_PRODUCT_CHECKPOINTS=1`. Non modificare la configurazione di produzione prima del collaudo con identità e dati sintetici.

## Flusso e confini

1. Nella stessa sessione autenticata del titolare, verificare identità e stato del lotto già aperto.
2. Avanzare `COMMERCIAL_REPORT_PRODUCT_ACQUIRE` per un singolo `artifactKey` e intervallo (`month`, `year_to_date`, `previous_year_to_date`). Non passare date, account, righe o numeri pagina: periodo, fonte e cursore derivano dal manifest e dal database. A gennaio lo storico precedente nell'anno non è applicabile.
3. Continuare finché `nextOffset` è nullo. Dopo un'interruzione o un esito incerto leggere prima `COMMERCIAL_REPORT_PRODUCT_CHECKPOINT`, azione `progress`, poi proseguire dalla prima pagina non salvata. Azione `page` rilegge una pagina salvata senza richiamare la fonte.
4. Le pagine congelano quanto risposto dalla fonte al momento della rispettiva lettura. Non sono uno snapshot transazionale unico: riaprire/verificare la copertura e la riconciliazione se la fonte cambia. Non interpretare `complete` dello stream come report pronto.
5. Le pagine appartengono al singolo report; un errore in un agente non invalida il checkpoint degli altri. Le operazioni usano la RPC prodotti già autorizzata tramite il client personale; la chiave di servizio rimane nel backend e accede soltanto alla persistenza interna. I due strumenti non sono disponibili a client non autorizzati, non cambiano l'accesso e non creano credenziali autonome.

## Collaudo prima dell'attivazione

Applicare la migrazione esclusivamente in staging, con schema esistente, un titolare e un lotto di test non collegati agli invii reali. Confermare che anon/authenticated non possano leggere la tabella o invocare la RPC, mentre il backend espone gli strumenti solo con il flag. Simulare arresto immediatamente dopo il salvataggio, replay, due chiamate concorrenti, revoca del piano, dati senza righe e blocco di un solo report. Verificare che batch, storico PDF, destinatari e coda email restino invariati. Disabilitare il flag per rimuovere i due strumenti senza eliminare risultati o permessi.

I checkpoint aggregati di fase 1 non contengono clienti, righe-fattura o PDF. Restano legati al lotto e sono eliminati con esso, non automaticamente al completamento. Dettagli documenti/clienti, categorie, trasformazione e renderer Progre qualificato, workers indipendenti e supervisione sono attività successive: non attivare nuovi trigger, tentativi di consegna o invii sulla base del solo checkpoint prodotti.


## Fase 2: righe fattura del consolidato Professional

Tenere disattivata anche la flag separata `COMMERCIAL_PROF_INVOICE_CHECKPOINTS` fino a collaudo. Sono necessarie entrambe le flag per esporre questi strumenti. Il perimetro è esclusivamente `group:prof` del lotto corrente, un agente Professional che compare in quel consolidato e nel suo report individuale, un codice prodotto già emerso dai checkpoint aggregati dello stesso agente/intervallo, e uno degli intervalli derivati dal mese del lotto.

- `COMMERCIAL_REPORT_PROF_INVOICE_CHECKPOINT`, `progress`: cursore persistito, ultimo SHA-256 e stato per quel singolo flusso. `page`: rilegge una pagina già salvata e verifica l'hash. Un nome di file o `complete` del singolo flusso non provano che il consolidato sia completo.
- `COMMERCIAL_REPORT_PROF_INVOICE_ACQUIRE`: usa esattamente il prossimo cursore, al massimo tre pagine in una chiamata, una transazione per pagina. Legge la RPC ufficiale sotto i permessi personali e non ha un percorso di importazione dati esterni. Dopo un esito incerto, controllare `progress`; non reinviare alla cieca.
- La persistenza contiene righe fattura sotto lo stesso backend Workspace, con identificativi necessari per riconciliazione e conteggi distinti e senza nomi cliente, descrizioni libere o contatti. L'accesso è limitato al titolare attivo con i moduli CRM e ordini PR. Nessun dato va in log o verso una destinazione nuova.
- Il checksum copre schema, lotto, report, agente, prodotto, date, periodo, finestra, cursori e contenuto. Le pagine sono immutabili. Lo stesso hash allo stesso cursore è innocuo; hash differente, stesso ID riga su più pagine o cursore discontinuo bloccano quel flusso. Non eliminare le pagine per forzare l'avanzamento. La deduplica fra agenti/finestre per il consolidato è da fare ancora nel compositore.
- Per lo staging simulare due committenti concorrenti dello stesso cursore (hash identico e divergente), la revoca del piano tra lettura e commit, tentativo da ruolo senza grant, ID riga ripetuto e rollback, checksum corrotto, riavvio a processo spento e nessun PDF/email. Verificare anche la visibilità reale dei nuovi strumenti nell’agente centrale; la sola presenza nel catalogo server non basta.

Il recupero ora può ripartire da una pagina fattura persistita, ma l’host di orchestrazione automatica e il renderer qualificato non sono introdotti da questa fase. Mancano ancora prove sulla copertura dei documenti/clienti, categorie, riconciliazione globale, consolidamento, rendering e distribuzione in staging. Le pagine nuove non riattivano batch, non cambiano la delega e non accodano email.
