# Integrazione checkpoint e consegna progressiva

Questa integrazione si basa su `main` al commit `eea3accde75ecf36643ac5f671e70bb5173483ef` e mantiene separati i lavori originali: [checkpoint #281](https://github.com/giannicappiello/sali-task/pull/281), commit `5ece667ddb8c81dd0bc0fee42ebdb51d944b09de`, e [consegna progressiva #282](https://github.com/giannicappiello/sali-task/pull/282), commit `44546de57bc0ec87a630a85b6e78ce290fce3b03`. Il percorso di upload e l'accodamento usano il piano del lotto; i checkpoint possono leggere una pagina in un lotto autorizzato aperto, ma non creano, accodano o inviano PDF. Le flag sono indipendenti e inizialmente disattivate. Il piano di novembre non cambia.

## Collaudo

- Eseguire i test di `server/reports/commercial-*.test.js`; per le funzioni di invio, usare una fixture che non dispone di credenziali reali o cron in esecuzione.
- Eseguire `PGLITE_MODULE=/percorso/pglite/dist/index.js node server/reports/commercial-combined-sql.smoke.mjs` con PGlite 0.3.15 esplicitamente selezionato. Il DB è in memoria. Dimostra l'ordine delle tre nuove migrazioni e la coesistenza della ripresa checkpoint e dell'invio progressivo per un medesimo lotto simulato: il checkpoint non crea buste, i primi PDF possono produrre ricevute prima del consolidato, il lotto resta aperto alla preparazione e solo tutti i PDF con tutte le ricevute congelate possono dichiararlo inviato.
- Il collaudo locale non dimostra l'integrazione PostgREST/OAuth/Agent Studio, la concorrenza distribuita o il trasporto Aruba. Prima del rilascio, usare staging autorizzato con dati sintetici, trasporto simulato e nessuna configurazione di produzione; non utilizzare un Vercel Preview se il DB non è sicuramente isolato.

## Gate rilascio

Seguire i due runbook [checkpoint](commercial-product-checkpoints.md) e [consegna progressiva](commercial-as-ready-delivery.md), portando in produzione esclusivamente il commit immutabile provato di questa integrazione e senza unione su `main`. Riconciliare la cronologia Supabase e verificare che un dry-run riporti **solo** le migrazioni approvate ancora pendenti, in ordine: `20261203111500`, `20261203182200`, `20261203184000`. Se emerge qualunque differenza, interrompere. Effettuare stage+promozione soltanto su `progre1/sali-task` e verificare `workspace.progre.it` e che Club non cambi. Tenere spente tutte le flag finché gate e approvazioni non risultano chiusi; nessuna attivazione sul novembre incompleto. La conferma della consegna progressiva in Workspace vale solo per i lotti futuri. L'attivazione delle flag non esegue il cron e non invia email. Conservare checkpoint e ricevute in rollback e non riconvertire i lotti.

I checkpoint non sono un renderer e questa integrazione non introduce un orchestratore autonomo fino all'ultimo PDF: composizione, QA e copertura dei documenti/clienti rimangono dipendenze operative separate.
