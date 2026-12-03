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

I checkpoint non contengono clienti, righe-fattura o PDF. Restano legati al lotto e sono eliminati con esso, non automaticamente al completamento. Dettagli documenti/clienti, categorie, trasformazione e renderer Progre qualificato, workers indipendenti e supervisione sono attività successive: non attivare nuovi trigger, tentativi di consegna o invii sulla base del solo checkpoint prodotti.
