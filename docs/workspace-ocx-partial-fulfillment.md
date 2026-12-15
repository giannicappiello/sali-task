# Sincronizzazione delle evasioni parziali OCX (Ordini PR)

- Per un OCX che esiste ancora, rileggi le quantità native correnti. Non sottrarre una seconda volta e non modificare l'ordine originale Workspace.
- Usa lo storico nativo dell'OCX per individuare gli OCM. Verifica tipo M, serie, numero, esercizio e cliente sul documento. Un movimento BC/FT non è un OCM. Non inferire figli da cliente, prodotto o quantità simili.
- Aggiorna insieme le righe residue e i documenti verificati, con chiave univoca nativa. L'OCM originale mantiene il suo posto. Le nuove letture dello stesso documento non duplicano le righe; una lettura superata non sovrascrive una nuova.
- Se il residuo è vuoto, l'OCX non è leggibile, il legame non è attestato o lo snapshot è incoerente, conserva la copia precedente e registra l'errore del documento. Questa modifica riguarda l'evasione parziale, non stabilisce automaticamente chiusura, annullamento, consegna o fatturazione.
- Nessuna emissione o modifica su Mexal. Ordini PH e Private restano fuori dal nuovo percorso.

Se l’OCM non è più leggibile e lo stesso riferimento è già registrato sullo stesso ordine e collegato documentalmente a una FT dello stesso cliente, conservare il collegamento storico e non ricrearlo. Il test di regressione copre la forma documentale con dati sintetici e non sostituisce la lettura del servizio nativo.

## Collaudo e rilascio
1. Collaudare su un caso reale autorizzato in sola lettura: riferimento OCX ancora aperto, quantità che rimane e riferimento del nuovo OCM. Verificare che `get_storico_ordine` esponga il nuovo OC nel perimetro del documento sorgente. In assenza di attestazione il codice non deve dedurre il collegamento.
2. In ambiente isolato applicare **solo** `20261215140000_workspace_ocx_partial_fulfillment.sql` e verificare i permessi RPC; coordinare migrazione e codice di emissione, che deve continuare a usare la chiave base vuota. Non applicare in blocco altre migrazioni pendenti.
3. Provare due sincronizzazioni consecutive, due evasioni sullo stesso articolo, esito incerto e contesa. Verificare nel dettaglio ordine che l'originale non cambi.
4. Promuovere esclusivamente Workspace, mantenendo `MEXAL_OCX_PARTIAL_SYNC_ENABLED=false` finché il controllo reale non è concluso. Monitorare gli errori di singolo documento e la durata del ciclo. In caso di problemi disattivare la flag; non cancellare dati o ripristinare il vecchio vincolo dopo aver importato documenti derivati.
