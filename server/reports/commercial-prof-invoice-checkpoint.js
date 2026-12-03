import { createHash } from 'node:crypto';
import { canReadModule } from '../ai/operational-read.js';
import { AGENTS, must, requireThat } from './commercial-policy.js';
import { authorizedBatch } from './commercial-service.js';
import { commercialProductCheckpointsEnabled, productWindows, commercialCheckpointRead } from './commercial-product-checkpoint.js';

const TABLE = 'commercial_report_prof_invoice_pages';
const SCOPE = 'group:prof';
const STREAMS = ['month', 'year_to_date', 'previous_year_to_date'];
const PAGE_SIZE = 50;
const MAX_OFFSET = 100000;
const PAGE_FIELDS = 'page_offset,next_offset,canonical_payload,content_sha256';
const FIELDS = ['line_id', 'document_id', 'document_number', 'document_date', 'document_status',
  'customer_code', 'product_code', 'quantity', 'unit', 'net_amount', 'line_position'];
const digest = value => createHash('sha256').update(value, 'utf8').digest('hex');
const validOffset = n => Number.isInteger(n) && n >= 0 && n <= MAX_OFFSET && n % PAGE_SIZE === 0;
const bounded = (value, n) => typeof value === 'string' && value.length <= n && value.trim().length > 0;
const numeric = value => Number.isFinite(value) || (typeof value === 'string' && value.length <= 64 &&
  /^-?\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)));
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

export const commercialProfInvoiceCheckpointsEnabled = () =>
  commercialProductCheckpointsEnabled() && globalThis.process.env.COMMERCIAL_PROF_INVOICE_CHECKPOINTS === '1';

function projectInvoicePage(rows, scope, nextOffset) {
  requireThat(Array.isArray(rows) && rows.length <= PAGE_SIZE &&
    (nextOffset === null || (nextOffset === scope.offset + PAGE_SIZE && rows.length === PAGE_SIZE)),
  'Pagina fatture o cursore non coerente.', 409);
  const seen = new Set();
  return rows.map(row => {
    requireThat(row && row.category === 'purchased' && row.product_code === scope.productCode &&
      bounded(row.line_id, 150) && row.line_id.startsWith('invoice:') && !seen.has(row.line_id) &&
      bounded(row.document_id, 150) && bounded(row.document_number, 150) &&
      day(row.document_date) && row.document_date >= scope.from && row.document_date <= scope.to &&
      bounded(row.document_status, 120) && bounded(row.customer_code, 100) &&
      (row.quantity === null || numeric(row.quantity)) &&
      (row.net_amount === null || numeric(row.net_amount)) &&
      (row.unit === null || bounded(row.unit, 30)) &&
      Number.isSafeInteger(row.line_position) && row.line_position >= 0,
    'Riga fattura duplicata, incompleta o fuori perimetro.', 409);
    seen.add(row.line_id);
    // Exact allowlist. Names, descriptions, addresses, contact fields and blobs
    // are not needed for consolidated counts or reconciliation.
    return Object.fromEntries(FIELDS.map(key => [key, row[key]]));
  });
}

function readVerified(row, scope) {
  requireThat(validOffset(row?.page_offset) && typeof row.canonical_payload === 'string' &&
    digest(row.canonical_payload) === row.content_sha256,
  'Integrità checkpoint fatture non verificata.', 409);
  let page;
  try { page = JSON.parse(row.canonical_payload); } catch { page = null; }
  requireThat(page?.schema === 1 && page.offset === row.page_offset && page.nextOffset === row.next_offset &&
    page.source === 'fatture' && Object.entries(scope).every(([key, value]) => page[key] === value),
  'Checkpoint fatture fuori perimetro o non compatibile.', 409);
  return {...page, sha256:row.content_sha256};
}

export async function commercialProfInvoiceCheckpoint(auth, input, {
  read, loadBatch = authorizedBatch, enabled = commercialProfInvoiceCheckpointsEnabled(),
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  requireThat(enabled, 'Checkpoint fatture Professional non attivi.', 503);
  requireThat(auth.profile?.ruoli?.amministratore_workspace === true &&
    canReadModule(auth, ['crm_b2b']) && canReadModule(auth, ['ordini_pr']),
  'Fatture Professional non autorizzate.', 403);
  const batch = await loadBatch(auth, input.batchId);
  requireThat(batch.status === 'requested', 'Lotto non aperto alla preparazione.', 409);
  const group = batch.manifest.find(item => item.key === SCOPE && item.kind === 'group');
  const agent = AGENTS.find(item => item.code === input.agentCode && item.network === 'prof');
  const individual = batch.manifest.find(item => item.key === agent?.code && item.kind === 'agent');
  requireThat(input.artifactKey === SCOPE && agent && group?.network === 'prof' && group.source === 'fatture'
    && group.agentCodes?.includes(agent.code) && individual?.network === 'prof' && individual.source === 'fatture'
    && individual.agentCodes?.length === 1 && individual.agentCodes[0] === agent.code,
  'Agente o consolidato Professional fuori dal manifest.', 403);
  const windows = productWindows(batch.period);
  requireThat(STREAMS.includes(input.stream) && windows[input.stream], 'Intervallo fatture non disponibile.');
  requireThat(bounded(input.productCode, 100) && input.productCode.trim() === input.productCode,
    'Codice prodotto non valido.');
  const scope = {
    batchId:batch.id, artifactKey:SCOPE, period:batch.period, agentCode:agent.code,
    productCode:input.productCode, stream:input.stream, ...windows[input.stream],
  };
  // Array containment on the stored aggregate payload verifies the exact product
  // code against existing successful official source data, without scanning names.
  const proof = () => auth.admin.from('commercial_report_product_pages').select('page_offset')
    .eq('batch_id', scope.batchId).eq('artifact_key', scope.agentCode).eq('stream',scope.stream)
    .contains('payload',{source:'fatture',from:scope.from,to:scope.to,agent:{code:scope.agentCode},rows:[{code:scope.productCode}]})
    .limit(1).maybeSingle();
  requireThat(must(await proof()), 'Prodotto non attestato negli aggregati ufficiali di agente e intervallo.', 409);
  const pages = () => auth.admin.from(TABLE).select(PAGE_FIELDS).eq('batch_id',scope.batchId)
    .eq('artifact_key',SCOPE).eq('agent_code',scope.agentCode).eq('product_code',scope.productCode).eq('stream',scope.stream);
  const latest = async () => {
    const row = must(await pages().order('page_offset',{ascending:false}).limit(1).maybeSingle());
    return row ? readVerified(row,scope) : null;
  };
  if (input.action === 'progress') {
    requireThat(input.offset === undefined && input.maxPages === undefined, 'Progress non accetta offset o maxPages.');
    const saved = await latest();
    return {...scope,status:saved ? saved.nextOffset === null ? 'complete' : 'pending' : 'new',
      nextOffset:saved ? saved.nextOffset : 0,lastSha256:saved?.sha256??null};
  }
  if (input.action === 'page') {
    requireThat(validOffset(input.offset) && input.maxPages === undefined, 'Offset non valido.');
    const row = must(await pages().eq('page_offset',input.offset).maybeSingle());
    requireThat(row, 'Pagina fatture non ancora acquisita.', 404);
    return readVerified(row,{...scope,offset:input.offset});
  }
  const maxPages = input.maxPages ?? 1;
  requireThat(input.action === 'advance' && input.offset === undefined &&
    Number.isInteger(maxPages) && maxPages >= 1 && maxPages <= 3,
  'Azione fatture non valida.');
  let saved = await latest(), pagesSaved = 0;
  for (let i = 0; i < maxPages; i++) {
    const offset = saved ? saved.nextOffset : 0;
    if (offset === null) break;
    requireThat(validOffset(offset), 'Troppe pagine fatture: verifica necessaria.', 409);
    const response = await commercialCheckpointRead(read,{
      kind:'lines',agentCode:scope.agentCode,productCode:scope.productCode,from:scope.from,to:scope.to,offset,
    },wait);
    requireThat(response?.source === 'fatture' && response.agent?.code === scope.agentCode &&
      response.from === scope.from && response.to === scope.to,
    'La pagina non corrisponde a fonte, agente o intervallo attesi.', 409);
    const rows = projectInvoicePage(response.rows,{...scope,offset},response.nextOffset);
    const canonical = JSON.stringify({schema:1,...scope,source:'fatture',offset,nextOffset:response.nextOffset,rows});
    const result = await auth.admin.rpc('commercial_report_commit_prof_invoice_page',{
      p_owner:auth.profile.id,p_batch:scope.batchId,p_artifact:SCOPE,p_agent:scope.agentCode,p_product:scope.productCode,
      p_stream:scope.stream,p_offset:offset,p_next:response.nextOffset,p_canonical:canonical,p_sha256:digest(canonical),
    });
    if (result.error?.code === '23505') {
      throw Object.assign(new Error('Righe fattura sovrapposte tra pagine. Verificare il checkpoint e la stabilità della fonte.'),{status:409});
    }
    if (result.error?.code === '22023') {
      throw Object.assign(new Error('Checkpoint fatture incoerente con la fonte salvata. Leggere progress; non sovrascrivere.'),{status:409});
    }
    if (result.error?.code === '42501') {
      throw Object.assign(new Error('Lotto fatture non più autorizzato.'),{status:403});
    }
    const committed = must(result);
    requireThat(committed === true || committed === false,'Checkpoint fatture non confermato. Leggere progress.',502);
    saved = await latest();
    requireThat(saved && saved.offset >= offset, 'Checkpoint fatture non confermato. Leggere progress.', 502);
    if (committed) pagesSaved++;
  }
  return {...scope,status:saved?.nextOffset === null ? 'complete' : 'page_saved',
    nextOffset:saved?.nextOffset??null,lastSha256:saved?.sha256??null,pagesSaved};
}
