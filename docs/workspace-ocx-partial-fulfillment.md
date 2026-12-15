# Sincronizzazione delle evasioni parziali OCX (Ordini PR)

- Per un OCX che esiste ancora, rileggi le quantità native correnti. Non sottrarre una seconda volta e non modificare l'ordine originale Workspace.
- Usa lo storico nativo dell'OCX per individuare gli OCM. Verifica tipo M, serie, numero, esercizio e cliente sul documento. Un movimento BC/FT non è un OCM. Non inferire figli da cliente, prodotto o quantità simili.
- Aggiorna insieme le righe residue e i documenti verificati, con chiave univoca nativa. L'OCM originale mantiene il suo posto. Le nuove letture dello stesso documento non duplicano le righe; una lettura superata non sovrascrive una nuova.
- Se due letture esatte confermano che l’OCX non esiste più, elimina il documento e le sue righe da Workspace nella stessa transazione che conserva o importa gli OCM attestati. Cancella il riferimento dal padre senza eliminare il padre o le fatture; un indicatore minimo impedisce che un nuovo invio ricrei il vecchio OCX. Timeout, dinieghi, risposte ambigue e una ricomparsa non consentono la cancellazione. Un residuo zero in un documento ancora presente non prova la scomparsa.
- Nessuna emissione o modifica su Mexal. Ordini PH e Private restano fuori dal nuovo percorso.

Se l’OCM non è più leggibile e lo stesso riferimento è già registrato sullo stesso ordine e collegato documentalmente a una FT dello stesso cliente, conservare il collegamento storico e non ricrearlo. Il test di regressione copre la forma documentale con dati sintetici e non sostituisce la lettura del servizio nativo.

## Collaudo e rilascio
1. Collaudare su un caso reale autorizzato in sola lettura: riferimento OCX ancora aperto, quantità che rimane e riferimento del nuovo OCM. Verificare che `get_storico_ordine` esponga il nuovo OC nel perimetro del documento sorgente. In assenza di attestazione il codice non deve dedurre il collegamento.
2. In ambiente isolato applicare **solo** `20261215140000_workspace_ocx_partial_fulfillment.sql` e verificare i permessi RPC; coordinare migrazione e codice di emissione, che deve continuare a usare la chiave base vuota. Non applicare in blocco altre migrazioni pendenti.
3. Provare due sincronizzazioni consecutive, due evasioni sullo stesso articolo, esito incerto, scomparsa confermata e contesa. Verificare nel dettaglio ordine che l'originale non cambi.
4. Promuovere esclusivamente Workspace, mantenendo `MEXAL_OCX_PARTIAL_SYNC_ENABLED=false` finché il controllo reale non è concluso. Monitorare gli errori di singolo documento e la durata del ciclo. In caso di problemi disattivare la flag; non cancellare dati o ripristinare il vecchio vincolo dopo aver importato documenti derivati.

## Verifica riproducibile, senza accessi reali
Eseguire i test Node dei flussi Mexal e, con PGlite 0.6.3 disponibile localmente,
`PGLITE_MODULE=/percorso/pglite/dist/index.js node test/ocx-fulfillment.integration.mjs`.
Il test usa il vero handler Workspace e la migrazione SQL su PostgreSQL temporaneo,
con adattatore Supabase e risposte Mexal sintetiche. Non verifica il gateway nativo né
PostgREST remoto; non esegue scritture aziendali. Verifica fisicamente che, a fronte di
due assenze certe, le righe dell’OCX vengano cancellate senza toccare OCM o fatture,
e che un ordine rimosso non possa essere reinviato.


## Risincronizzazione una tantum dei documenti già esistenti
Con la rotta di automazione Mexal di Workspace usare, da una sessione amministratore
e in POST, il payload `{ "action": "run_now", "syncType": "orders", "ocxBatch": { "ids": ["<UUID documento OCX>"], "dryRun": true } }`.
Congelare una lista degli UUID dei soli OCX Ordini PR compresi nello stesso snapshot;
includere i già assenti nell'archivio solo come candidati da rileggere, non come ordini
da eliminare senza verifica. Usare lotti da 1 a 10 UUID e un registro per ID di esiti
e riprese. Il preflight non scrive neppure un registro sync; restituisce righe residue,
riferimenti OCM e candidati all'eliminazione o non verificati senza esporre anagrafiche.
Il successivo `dryRun: false` richiede la flag attiva e ripete le letture prima di scrivere.
Non invocare la sincronizzazione generica di Ordini per risincronizzare solo gli OCX.
Verificare il primo ID in produzione controllata prima dei restanti lotti; non
applicare al buio candidati mancanti, righe con esito incerto o importi storici.
