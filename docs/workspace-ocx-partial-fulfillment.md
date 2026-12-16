# Residuo OCX senza OCM intermedio

Il nuovo percorso vale solo per gli OCX Ordini PR. Legge il residuo direttamente
da Mexal in due snapshot coerenti e aggiorna le sole righe del documento
Workspace. Non richiede lo storico e non crea OCM; non cambia la chiave
primaria di ordini_documenti_mexal né gli upsert dei normali invii. La
sincronizzazione delle fatture resta indipendente: il riferimento all'ordine si
conserva se attestato da Mexal; non si inventano collegamenti.

Quando due letture esatte attestano l'assenza del documento, elimina OCX e righe
residue in un'unica transazione, conservando l'ordine padre, i riferimenti
contabili già noti, le fatture e gli OCM esistenti. Il riferimento OCX visibile
viene svuotato e un marcatore sul padre impedisce il reinvio del documento
rimosso. Un 404 generico, un timeout, un diniego, uno snapshot incompleto o
un documento che ricompare non autorizzano la cancellazione. Un documento
ancora presente a residuo zero non è un documento scomparso.

## Verifica riproducibile
`node --test server/mexal/{sync-order-documents,reconcile-ocx-fulfillment}.test.js`

Con PGlite 0.6.3 disponibile localmente:
`PGLITE_MODULE=/percorso/pglite/dist/index.js node test/ocx-fulfillment.integration.mjs`

I test eseguono il vero handler Workspace e la migrazione su PostgreSQL
temporaneo con risposte Mexal sintetiche. Non verificano la sessione Workspace
o il gateway Mexal di produzione e non eseguono scritture aziendali.

## Rilascio e recupero dei documenti esistenti
1. Collaudare da una sessione amministratore in un ambiente separato. Leggere
   OCX 1/17810 in modalità dry-run e confrontare tipo, anno, cliente, otto righe
   e 81 pezzi con Mexal. Verificare che FT 1/1804 resti consultabile e riporti
   IT0190, 12 pezzi, con il riferimento OC 1/17809 attestato nella fattura.
2. Verificare i permessi RPC e l'esatta risposta di assenza (non l'HTTP 404 da
   solo). Applicare solo la migrazione OCX approvata; nessun insieme di
   migrazioni pregresse o deploy del progetto Club.
3. Con la flag `MEXAL_OCX_PARTIAL_SYNC_ENABLED=false`, usare la rotta di
   automazione Mexal di Workspace, in POST:
   `{"action":"run_now","syncType":"orders","ocxBatch":{"ids":["<UUID OCX>"],"dryRun":true}}`.
   Il preflight non scrive alcun dato o registro. Gli ID non pertinenti
   risultano esclusi; gli esiti incerti non sono candidati all'eliminazione.
4. Attivare le scritture in modo controllato dopo il confronto reale. Provare
   solo il primo OCX e verificare la fattura. Poi acquisire gli ID degli OCX
   da un'unica lettura e usare gruppi da 1–10 ID, ciascuno con preflight e
   scrittura `dryRun:false` che ripete le letture. Tenere disattivate separatamente la cancellazione (`MEXAL_OCX_DELETE_ENABLED`) e la sincronizzazione automatica (`MEXAL_OCX_SCHEDULED_SYNC_ENABLED`) finché le rispettive verifiche non passano. Registrare esiti e riprese
   senza usare lo strumento generico per il recupero una tantum. Misurare i
   tempi del ciclo automatico prima di considerare terminato il rilascio.

## OCI Ordini PR
Il pannello amministratore verifica la riclassificazione OCX → OCI su ID espliciti.
Servono due letture coerenti del modulo Mexal I sullo stesso cliente e documento.
L’operazione mantiene ID e riferimenti, aggiorna il numero sul padre e non emette ordini.
Per OCI già classificati, la rimozione richiede assenza nativa esatta e un DDT o
una fattura verificabili dello stesso cliente, con riferimento esatto di anno,
serie e numero all’OCI. Il riferimento e l’identità del documento successivo
rimangono in Workspace. Timeout, corrispondenze incomplete e documenti soltanto
segnati mancanti non autorizzano la rimozione.
MEXAL_OCI_LIFECYCLE_ENABLED abilita i lotti autenticati. Il worker corrente usa
la stessa verifica OCI solo se anche MEXAL_OCI_SCHEDULED_SYNC_ENABLED è attiva.
