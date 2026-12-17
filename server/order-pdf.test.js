import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { jsPDF } from "jspdf";
import { buildOrderPdfModel, createMexalDocumentPdfFiles, createOrderPdf, createZipArchive, downloadMyPharmaDocumentPdf, downloadOrderPdf, fitTextInCell, formatMexalDocumentNumber, getMexalDocuments, isLetterheadNotConfigured } from "../src/modules/orders/services/orderPdf.js";
import { enrichOrderLinesWithBarcode } from "../src/modules/orders/services/orderLineBarcode.js";

test("il modello PDF usa il motore economico condiviso per quindici righe", () => {
  const lines = Array.from({ length: 15 }, (_, index) => ({ codice_articolo: `A-${index}`, quantita: 2, prezzo_listino: 10, sconto_commerciale: "10", aliquota_iva: 22 }));
  const model = buildOrderPdfModel({ mexal_documents: [{ tipo_documento: "OCM", serie: 1, numero: "16531" }, { tipo_documento: "OCI", serie: 3, numero: "456" }] }, lines);
  assert.equal(model.lines.length, 15);
  assert.equal(model.totals.totale_imponibile, 270);
  assert.equal(model.totals.totale_iva, 59.4);
  assert.equal(model.totals.totale_documento, 329.4);
  assert.equal(model.vat.length, 1);
  assert.deepEqual(model.documents, [{ type: "OCM", serie: "1", numero: "16531" }, { type: "OCI", serie: "3", numero: "456" }]);
});

test("il PDF usa il numero completo del documento Mexal e mantiene Workspace solo come riferimento", async () => {
  const document = { type: "OCM", serie: "1", numero: "16531" };
  const pdf = await createOrderPdf({ data_ordine: "2026-07-20", numero_ordine_visualizzato: "3/2026", mexal_documents: [{ tipo_documento: "OCM", serie: 1, numero: "16531" }] }, [{ codice_articolo: "A", quantita: 1, prezzo_listino: 1 }], { logo: false, document });
  const output = pdf.output();
  assert.match(output, /DOCUMENTO/);
  assert.match(output, /Ordine cliente OCM/);
  assert.match(output, /NUMERO DOCUMENTO/);
  assert.match(output, /OCM 1\/16531/);
  assert.match(output, /RIFERIMENTO WORKSPACE/);
  assert.match(output, /3\/2026/);
  assert.doesNotMatch(output, /NUMERO ORDINE WORKSPACE/);
  assert.match(output, /20-07-2026/);
  assert.doesNotMatch(output, /20\/07\/2026|2026-07-20/);
});

test("il PDF degli ordini PH riporta il barcode dell'articolo oltre a codice e descrizione", async () => {
  const line = { codice_articolo: "IT-001", descrizione: "Crema corpo", ean: "8051234567890", quantita: 1, prezzo_listino: 10 };
  const phPdf = await createOrderPdf({ modulo_ordini: "ph" }, [line], { logo: false });
  const phOutput = phPdf.output();
  assert.match(phOutput, /CODICE \/ BARCODE/);
  assert.match(phOutput, /IT-001/);
  assert.match(phOutput, /Crema corpo/);
  assert.match(phOutput, /8051234567890/);

  const profPdf = await createOrderPdf({ modulo_ordini: "prof" }, [line], { logo: false });
  const profOutput = profPdf.output();
  assert.match(profOutput, /ARTICOLO/);
  assert.doesNotMatch(profOutput, /8051234567890/);
});

test("il PDF PH mostra il prezzo unitario netto calcolato dopo gli sconti", async () => {
  const pdf = await createOrderPdf({ modulo_ordini: "ph" }, [{
    codice_articolo: "IT-NETTO",
    descrizione: "Articolo scontato",
    ean: "8051111111111",
    quantita: 2,
    prezzo_listino: 100,
    sconto_commerciale: "10+5",
    aliquota_iva: 22,
  }], { logo: false });
  const output = pdf.output();
  assert.match(output, /PREZZO NETTO/);
  assert.match(output, /85,50/);
  assert.match(output, /200,00/);
});

test("il fallback PDF riconosce l'assenza intestazione anche se l'API storica ha rimappato il codice", () => {
  assert.equal(isLetterheadNotConfigured({ code: "LETTERHEAD_NOT_CONFIGURED" }), true);
  assert.equal(isLetterheadNotConfigured({ code: "LETTERHEAD_RESOLUTION_FAILED", message: "LETTERHEAD_NOT_CONFIGURED" }), true);
  assert.equal(isLetterheadNotConfigured({ code: "LETTERHEAD_RESOLUTION_FAILED", message: "Errore database" }), false);
});

test("il barcode viene salvato sulle nuove righe e recuperato per gli ordini storici", async () => {
  const [newOrderSource, migration] = await Promise.all([
    readFile(new URL("../src/modules/orders/pages/NewOrder.jsx", import.meta.url), "utf8"),
    readFile(new URL("../supabase/migrations/20260914150000_ph_order_line_barcode.sql", import.meta.url), "utf8"),
  ]);
  assert.match(newOrderSource, /ean: normalize\(line\.ean \|\| line\.prodotto_origine\?\.ean\) \|\| null/);
  assert.match(migration, /alter table if exists public\.ordini_righe[\s\S]*add column if not exists ean text/i);
  assert.match(migration, /update public\.ordini_righe as line[\s\S]*from public\.ordini_prodotti_cache as product/i);
  assert.match(migration, /before insert or update of codice_articolo, ean/i);
});

test("la stampa PH recupera dall'anagrafica il barcode mancante senza sovrascrivere gli snapshot", async () => {
  const calls = [];
  const db = {
    from(table) {
      calls.push(table);
      return {
        select(columns) {
          calls.push(columns);
          return {
            async in(column, values) {
              calls.push([column, values]);
              return { data: [{ codice_articolo: "IT-OLD", ean: "8050000000001" }], error: null };
            },
          };
        },
      };
    },
  };
  const lines = await enrichOrderLinesWithBarcode(db, [
    { codice_articolo: "IT-OLD", descrizione: "Storico" },
    { codice_articolo: "IT-SAVED", ean: "8059999999999", descrizione: "Snapshot" },
  ]);
  assert.equal(lines[0].ean, "8050000000001");
  assert.equal(lines[1].ean, "8059999999999");
  assert.deepEqual(calls, ["ordini_prodotti_cache", "codice_articolo,ean", ["codice_articolo", ["IT-OLD"]]]);
});

test("il riferimento Workspace termina prima della tabella articoli", async () => {
  const source = await readFile(new URL("../src/modules/orders/services/orderPdf.js", import.meta.url), "utf8");
  assert.match(source, /const ARTICLE = \{ top: 94, bottom: 210,/);
  assert.match(source, /y \+ 48, right - mid, 10, "Riferimento Workspace"/);
  assert.match(source, /const top = pageRows\.length \? ARTICLE\.continuationTop : ARTICLE\.top/);
});

test("i documenti OCM e OCX mantengono serie e numero distinti", async () => {
  const order = { mexal_documents: [{ tipo_documento: "OCM", serie: 1, numero: "16531" }, { tipo_documento: "OCX", serie: 2, numero: "123" }] };
  const documents = getMexalDocuments(order);
  assert.deepEqual(documents.map(formatMexalDocumentNumber), ["OCM 1/16531", "OCX 2/123"]);
  for (const document of documents) {
    const pdf = await createOrderPdf(order, [{ codice_articolo: "A", quantita: 1, prezzo_listino: 10 }], { logo: false, document });
    const output = pdf.output();
    assert.match(output, new RegExp(formatMexalDocumentNumber(document)));
    assert.doesNotMatch(output, /PREZZO\) Tj\n\(OC[MXI]/);
  }
});

test("PR scarica il singolo PDF usando le quantità del documento Mexal selezionato", async () => {
  const ocm = { tipo_documento: "OCM", serie: 1, numero: 101, righe: [
    { ordine_riga_id: "a", codice_articolo: "OCMSOLO", quantita: 3, prezzo: 8, sconto: "20" },
  ] };
  const ocx = { tipo_documento: "OCX", serie: 1, numero: 102, righe: [
    { ordine_riga_id: "b", codice_articolo: "OCXSOLO", quantita: 2, prezzo: 9, sconto: "10" },
  ] };
  const order = { modulo_ordini: "prof", mexal_documents: [ocm, ocx] };
  const lines = [
    { id: "a", quantita: 9, quantita_ocm: 9, prezzo_listino: 10 },
    { id: "b", quantita: 9, quantita_ocx: 9, prezzo_listino: 10 },
  ];
  for (const [selectedDocument, own, other, total] of [[ocm, /OCMSOLO/, /OCXSOLO/, /24,00/], [ocx, /OCXSOLO/, /OCMSOLO/, /18,00/]]) {
    const downloads = [];
    const result = await downloadOrderPdf(order, lines, { selectedDocument, save: (blob, name) => downloads.push([blob, name]) });
    assert.equal(result.type, "pdf");
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0][1], `ordine-${selectedDocument.tipo_documento}-1-${selectedDocument.numero}.pdf`);
    const pdf = await downloads[0][0].text();
    assert.match(pdf, own);
    assert.doesNotMatch(pdf, other);
    assert.match(pdf, total);
  }
});

test("PH scarica i documenti MyPharma con prezzi, quantità e trasporto trasmessi", async () => {
  const order = { modulo_ordini: "ph", numero_ordine_visualizzato: "123/2026", addebito_spedizione: 7 };
  const lines = [
    { id: "a", codice_articolo: "PH-PRINCIPALE", quantita: 10, prezzo_listino: 10, aliquota_iva: 22 },
    { id: "b", codice_articolo: "PH-STRALCIO", quantita: 8, prezzo_listino: 9, aliquota_iva: 22 },
    { riga_spedizione: true, imponibile_riga: 7, iva_riga: 1.54, totale_riga: 8.54 },
  ];
  const parts = [
    { type: "OCM", id: "2026.301", allocation: { righe: [{ id: "a", quantita: 2, ean: "8050000000001", prezzo_netto: 4 }], trasporto: 7 } },
    { type: "OCX", id: "2026.302", allocation: { righe: [{ id: "b", quantita: 3, ean: "8050000000002", prezzo_netto: 2 }], trasporto: 0 } },
  ];
  const downloads = [];
  for (const part of parts) {
    await downloadMyPharmaDocumentPdf(order, lines, part, { save: (blob, name) => downloads.push([blob, name]) });
  }
  assert.deepEqual(downloads.map(([, name]) => name), ["ordine-mypharma-OCM-2026.301.pdf", "ordine-mypharma-OCX-2026.302.pdf"]);
  const [main, backorder] = await Promise.all(downloads.map(([blob]) => blob.text()));
  assert.match(main, /OCM 2026\.301/);
  assert.match(main, /PH-PRINCIPALE[\s\S]*8050000000001/);
  assert.doesNotMatch(main, /PH-STRALCIO/);
  assert.match(main, /15,00/);
  assert.match(backorder, /OCX 2026\.302/);
  assert.match(backorder, /PH-STRALCIO[\s\S]*8050000000002/);
  assert.doesNotMatch(backorder, /PH-PRINCIPALE|\(7,00\) Tj/);
  assert.match(backorder, /\(6,00\) Tj/);
});

test("un solo documento scarica un PDF, più documenti un solo ZIP con tutti i PDF", async () => {
  const one = { numero_ordine_visualizzato: "3/2026", mexal_documents: [{ tipo_documento: "OCM", serie: 1, numero: "16531" }] };
  const multiple = { numero_ordine_visualizzato: "3/2026", mexal_documents: [{ tipo_documento: "OCM", serie: 1, numero: "16531" }, { tipo_documento: "OCX", serie: 1, numero: "16532" }, { tipo_documento: "OCI", serie: 1, numero: "16533" }] };
  const lines = [{ codice_articolo: "IT-1", quantita: 3, quantita_ocm: 2, quantita_ocx: 1, prezzo_listino: 10 }, { codice_articolo: "IMP-1", quantita: 4, prezzo_listino: 5 }];
  const singleDownloads = [];
  const single = await downloadOrderPdf(one, lines, { save: (_blob, name) => singleDownloads.push(name) });
  assert.equal(single.type, "pdf");
  assert.deepEqual(singleDownloads, ["ordine-OCM-1-16531.pdf"]);
  const files = await createMexalDocumentPdfFiles(multiple, lines);
  assert.deepEqual(files.map(({ name }) => name), ["ordine-OCM-1-16531.pdf", "ordine-OCX-1-16532.pdf", "ordine-OCI-1-16533.pdf"]);
  const archive = createZipArchive(files);
  assert.equal(new DataView(archive.buffer).getUint32(0, true), 0x04034b50, "ZIP local header");
  const text = new TextDecoder().decode(archive);
  files.forEach(({ name }) => assert.match(text, new RegExp(name.replaceAll(".", "\\."))));
  const downloads = [];
  const result = await downloadOrderPdf(multiple, lines, { save: (_blob, name) => downloads.push(name) });
  assert.equal(result.type, "zip");
  assert.deepEqual(downloads, ["ordine-3-2026-documenti-mexal.zip"]);
});

test("OCI contiene solo le righe assegnate e usa la quantità OCI, non il prefisso IMP", async () => {
  const order = { mexal_documents: [
    { tipo_documento: "OCM", serie: 1, numero: "101" },
    { tipo_documento: "OCX", serie: 1, numero: "102" },
    { tipo_documento: "OCI", serie: 1, numero: "103" },
  ] };
  const files = await createMexalDocumentPdfFiles(order, [
    { codice_articolo: "IT-RESERVED", descrizione: "Prodotto prenotato", quantita: 10, quantita_oci: 3, prezzo_listino: 10, aliquota_iva: 22 },
    { codice_articolo: "IMP-OCM", quantita: 2, quantita_ocm: 2, prezzo_listino: 10 },
    { codice_articolo: "IT-OCX", quantita: 5, quantita_ocx: 5, prezzo_listino: 10 },
  ]);
  const oci = new TextDecoder().decode(files.find(f => f.name.includes("OCI")).data);
  assert.match(oci, /IT-RESERVED/);
  assert.doesNotMatch(oci, /IMP-OCM|IT-OCX/);
  assert.match(oci, /36,60/, "totale calcolato su 3 pezzi con IVA, non sui 10 dell'ordine");
  const ocm = new TextDecoder().decode(files.find(f => f.name.includes("OCM")).data);
  assert.match(ocm, /IMP-OCM/);
  assert.doesNotMatch(ocm, /IT-RESERVED|IT-OCX/);
  const ocx = new TextDecoder().decode(files.find(f => f.name.includes("OCX")).data);
  assert.match(ocx, /IT-OCX/);
  assert.doesNotMatch(ocx, /IT-RESERVED|IMP-OCM/);
});

test("il PDF con almeno quindici righe gestisce più pagine e intestazioni", async () => {
  const lines = Array.from({ length: 45 }, (_, index) => ({ codice_articolo: `A-${index}`, descrizione: `Articolo molto descrittivo ${index}`, quantita: 1, prezzo_listino: 10, aliquota_iva: 22 }));
  const pdf = await createOrderPdf({ id: "ordine-test", data_ordine: "2026-07-20" }, lines, { logo: false });
  assert.ok(pdf.internal.getNumberOfPages() > 1);
  const output = pdf.output();
  assert.match(output, /ARTICOLO/);
  assert.match(output, /FIRMA VETTORE/);
  assert.match(output, /TOTALE DA PAGARE/);
});

test("il layout usa il listino nell'importo e non inventa dati logistici", async () => {
  const order = { id: "ordine-listino", data_ordine: "2026-07-20", commenti: "Consegna mattina" };
  const lines = [{ codice_articolo: "A-1", quantita: 2, prezzo_listino: 100, sconto_commerciale: "50+35+5", aliquota_iva: 22 }];
  const model = buildOrderPdfModel(order, lines);
  assert.equal(model.totale_merce, 200);
  assert.equal(model.totals.totale_imponibile, 61.75);
  const pdf = await createOrderPdf(order, lines, { logo: false });
  const output = pdf.output();
  assert.match(output, /200,00/);
  assert.match(output, /50\+35/);
  assert.match(output, /\+5/);
  assert.match(output, /22/);
  assert.doesNotMatch(output, /a cura del vettore \/ come da accordi/);
});

test("adatta UUID e note lunghi senza oltrepassare le rispettive celle", () => {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const result = fitTextInCell(doc, "70d8b2f6-9108-4163-af87-07e52e343862", 10, 10, 30, 7, { fontSize: 7, minFontSize: 5, maxLines: 2 });
  assert.ok(result.lines.length <= 2);
  assert.ok(result.fontSize <= 7);
  assert.ok(result.fontSize >= 5);
});

test("il riepilogo mantiene acconto e abbuono vuoti e calcola il dovuto", async () => {
  const order = { id: "ordine-vuoto", data_ordine: "2026-07-20", commenti: "Nota Workspace molto lunga da contenere esclusivamente nella cella note senza invadere i campi logistici" };
  const lines = [{ codice_articolo: "A-1", quantita: 1, prezzo_listino: 100, aliquota_iva: 22 }];
  const pdf = await createOrderPdf(order, lines, { logo: false });
  const output = pdf.output();
  assert.match(output, /TOTALE DA PAGARE/);
  assert.doesNotMatch(output, /ACCONTO\) Tj\n\(122,00/);
  assert.doesNotMatch(output, /ABBUONO\) Tj\n\(122,00/);
  assert.match(output, /122,00/);
});

test("usa una griglia IVA separata e un logo di intestazione realmente maggiorato", async () => {
  const source = await readFile(new URL("../src/modules/orders/services/orderPdf.js", import.meta.url), "utf8");
  assert.match(source, /const maxWidth = continuation \? 44 : 72/);
  assert.match(source, /doc\.getImageProperties\(logo\)/);
  assert.match(source, /80128 Napoli \(NA\)/);
  assert.doesNotMatch(source, /80122 Napoli/);
  assert.match(source, /const vatX = 52; const vatY = y \+ 20; const vatW = 104/);
  assert.match(source, /width: 16[\s\S]*width: 20[\s\S]*width: 24[\s\S]*width: 22[\s\S]*width: 22/);
  assert.doesNotMatch(source, /order\.acconto \? money\(model\.totals\.totale_documento\)/);
  assert.doesNotMatch(source, /order\.abbuono \? money\(model\.totals\.totale_documento\)/);
});

test("PH conserva il logo Sali anche con intestazione gestita e senza rete", async () => {
  const { SALI_LOGO_DATA_URL } = await import("../src/modules/orders/services/saliLogo.js");
  assert.equal(SALI_LOGO_DATA_URL, `data:image/png;base64,${(await readFile(new URL("../public/logo.png", import.meta.url))).toString("base64")}`);
  const pdf = await createOrderPdf({ modulo_ordini: "ph" }, Array.from({length: 20}, () => ({codice_articolo: "PH", quantita: 1, prezzo_listino: 10})), { managedLetterhead: true });
  assert.equal(pdf.getNumberOfPages(), 2);
  assert.equal(Object.keys(pdf.internal.collections.addImage_images).length, 1);
  assert.doesNotMatch(pdf.output(), /PROGRE/);
});

test('PR e PH omettono commenti e note di fallback da bozze, documenti Mexal e allegati email senza modificare gli ordini', async()=>{
  const {createOrderPdfAttachments}=await import('./orders/order-pdf-server.js');
  const lines=[{codice_articolo:'IT-01',quantita:1,quantita_ocm:1,quantita_ocx:1,quantita_oci:1,prezzo_listino:10}];
  for(const modulo_ordini of ['prof','ph',undefined]){
    for(const commenti of ['COMMENTO_INTERNO_RISERVATO','']){
      const order={modulo_ordini,commenti,note_mexal:'NOTA_INTERNA_FALLBACK'};
      for(const type of [null,'OCM','OCI','OCX']){
        const pdf=await createOrderPdf(order,lines,{logo:false,document:type?{type,serie:'1',numero:'123'}:null});
        assert.doesNotMatch(pdf.output(),/COMMENTO_INTERNO_RISERVATO|NOTA_INTERNA_FALLBACK/);
      }
      const attachments=await createOrderPdfAttachments({order,lines,documents:['OCM','OCI','OCX'].map(tipo_documento=>({tipo_documento,serie:1,numero:123}))});
      for(const attachment of attachments)assert.doesNotMatch(new TextDecoder().decode(attachment.content),/COMMENTO_INTERNO_RISERVATO|NOTA_INTERNA_FALLBACK/);
      assert.equal(order.commenti,commenti);assert.equal(order.note_mexal,'NOTA_INTERNA_FALLBACK');
    }
  }
  for(const order of [{modulo_ordini:'private',commenti:'NOTA_PRIVATE'},{party_kind:'supplier',commenti:'NOTA_FORNITORE'}]){
    const pdf=await createOrderPdf(order,lines,{logo:false});assert.ok(pdf.output().includes(order.commenti));
  }
});
