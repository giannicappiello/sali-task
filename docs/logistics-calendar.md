# Calendario carico/scarico

- Modulo autonomo `calendario_logistica`, area/menu Logistica.
- Schermata interna: `/logistica/calendario-carico-scarico` (`logistica.calendario`).
- Pagina corrieri: `/prenota-carico-scarico` (`logistica.prenotazione_pubblica`).
- Entrambe registrate nel catalogo Menu/Moduli/Schermate; la schermata pubblica non appare nel menu interno. La sua disattivazione sospende le richieste pubbliche sul backend.
- Lunedì–venerdì, 16 fasce dalle 08:00 alle 15:30; fine operatività alle 16:00, fuso Europe/Rome. Prenotazioni entro 180 giorni, conferma immediata, un mezzo per fascia.
- Ogni appuntamento crea una sola attività `v4_fasi_progetto`, collegata al reparto Magazzino tramite `v4_fase_reparti`. Le variazioni aggiornano la stessa attività; annullamento libera la fascia e annulla l'attività.
- Destinatario iniziale notifiche: Paolo Casaburo, individuato da nome/cognome attivi in migrazione. Le notifiche usano `notifiche` e la coda push esistente. Configurazione modificabile nella schermata dagli utenti con `logistics.calendar.configure`.
- Le tabelle nuove sono riservate al backend (`service_role`, RLS attiva). Il corriere vede soltanto fasce libere e conferma della propria richiesta. Nessun accesso pubblico al calendario nominativo.
- Un indice univoco parziale impedisce doppie prenotazioni. Appuntamento, attività, notifica e audit vengono scritti in un'unica transazione. `request_id` gestisce i retry; `version` protegge le modifiche concorrenti. Letture pubbliche e prenotazioni hanno limiti persistenti di frequenza.

## Verifica

`node --test test/logistics-calendar.test.mjs` con `PGLITE_MODULE` impostato al modulo PGlite locale esegue anche i test SQL di migrazione, concorrenza, retry, aggiornamento attività, notifica, annullamento, rollback e accessi negati ad anon/authenticated.

Eseguire inoltre ESLint sui nuovi file e `npm run build`. Le prove usano dati sintetici e non inviano prenotazioni/notifiche di test al magazzino.

## Rilascio

Applicare la migrazione `20261216140017_logistics_loading_calendar.sql` prima di distribuire il codice. Verificare in lettura configurazione, catalogo, permessi degli addetti e disponibilità pubblica. Il controllo visivo mediante browser non è stato completato perché il servizio di controllo restituiva timeout.
