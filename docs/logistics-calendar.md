# Calendario carico/scarico

- Modulo iniziale `calendario_logistica`, area/menu Logistica. La rotta interna verifica la schermata `logistica.calendario` e segue i collegamenti modulo/schermata correnti del catalogo, consentendo di riorganizzare i moduli dalle impostazioni senza vincolare la rotta al codice iniziale.
- Schermata interna: `/logistica/calendario-carico-scarico` (`logistica.calendario`).
- Pagina corrieri: `/prenota-carico-scarico` (`logistica.prenotazione_pubblica`).
- Entrambe registrate nel catalogo Menu/Moduli/Schermate; la schermata pubblica non appare nel menu interno. La sua disattivazione sospende le richieste pubbliche sul backend.
- Lunedì–venerdì, fasce di 30 minuti, fuso Europe/Rome. Apertura, chiusura e mezzi contemporanei (1–50) sono modificabili dalla configurazione. Valori iniziali: 08:00–16:00 e un mezzo. Prenotazioni entro 180 giorni e conferma immediata.
- Ogni appuntamento crea una sola attività `v4_fasi_progetto`, collegata al reparto Magazzino tramite `v4_fase_reparti`. Le variazioni aggiornano la stessa attività; annullamento libera la fascia e annulla l'attività.
- Destinatario iniziale notifiche: Paolo Casaburo, individuato da nome/cognome attivi in migrazione. Le notifiche usano `notifiche` e la coda push esistente. Il collegamento alla nuova attività è in `metadata.workspace_task_id`; `notifiche.task_id` rimane riservato alle attività legacy. Configurazione modificabile nella schermata dagli utenti con `logistics.calendar.configure`.
- Le tabelle nuove sono riservate al backend (`service_role`, RLS attiva). Il corriere vede soltanto fasce libere e conferma della propria richiesta. Nessun accesso pubblico al calendario nominativo.
- Un controllo transazionale con lock per fascia impedisce di superare la capacità configurata. Una fascia bloccata è indisponibile per tutti i mezzi. Riduzioni di orario o capacità incompatibili con appuntamenti futuri vengono rifiutate. Gli appuntamenti storici fuori dai nuovi orari restano visibili.
- Appuntamento, attività, notifica e audit vengono scritti in un'unica transazione. `request_id` gestisce i retry; `version` protegge le modifiche concorrenti. Letture pubbliche e prenotazioni hanno limiti persistenti di frequenza.

## Verifica

`node --test test/logistics-calendar.test.mjs` con `PGLITE_MODULE` impostato al modulo PGlite locale esegue anche i test SQL di migrazione, concorrenza, retry, aggiornamento attività, notifica, annullamento, rollback e accessi negati ad anon/authenticated.

Eseguire inoltre ESLint sui nuovi file e `npm run build`. Le prove usano dati sintetici e non inviano prenotazioni/notifiche di test al magazzino.

## Rilascio

Applicare in ordine `20261216140017_logistics_loading_calendar.sql` poi `20261217065040_logistics_calendar_hours_capacity.sql` e `20261218090953_logistics_booking_notification_link.sql` prima di distribuire il codice. Verificare in lettura configurazione, catalogo, permessi degli addetti e disponibilità pubblica. Il controllo visivo mediante browser non è stato completato perché il servizio di controllo restituiva timeout.

## Accesso clienti esterni

`logistica.calendario` e `magazzino.allestisci_ordini` sono riservate agli utenti interni, anche in presenza di aree, moduli o eccezioni ereditati. Il controllo centrale riconosce ruoli cliente/portale e i collegamenti cliente Workspace o documentali legacy, in coerenza con le API logistiche. La pagina pubblica corrieri resta separata. La migrazione `20261220193202_logistics_staff_screen_access.sql` applica il limite alle autorizzazioni delle schermate; il frontend lo applica anche a menu e accesso diretto.
