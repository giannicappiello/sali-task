import { canReadModule } from '../ai/operational-read.js';
import { AGENTS, must, requireThat } from './commercial-policy.js';
import { authorizedBatch } from './commercial-service.js';

const TABLE = 'commercial_report_product_pages';
const MAX_OFFSET = 100000;
const PAGE_SIZE = 50;
const STREAMS = ['month', 'year_to_date', 'previous_year_to_date'];
const TRANSIENT = new Set([429, 502, 503, 504]);

export const commercialProductCheckpointsEnabled = () =>
  globalThis.process.env.COMMERCIAL_PRODUCT_CHECKPOINTS === '1';

function iso(year, month, day) {
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

export function productWindows(period) {
  requireThat(typeof period === 'string' && /^\d{4}-(0[1-9]|1[0-2])-01$/.test(period), 'Mese report non valido.');
  const year = Number(period.slice(0, 4)), month = Number(period.slice(5, 7));
  const monthEnd = iso(year, month, 0), yearStart = iso(year, 0, 1);
  return {
    month: { from: period, to: monthEnd },
    year_to_date: { from: yearStart, to: monthEnd },
    previous_year_to_date: month === 1 ? null : { from: yearStart, to: iso(year, month - 1, 0) },
  };
}

export async function commercialCheckpointRead(read, request, wait) {
  for (let retries = 0;; retries++) {
    try {
      return await read(request);
    } catch (error) {
      // Only a known transient HTTP response from a read is retried.
      if (retries >= 2 || !TRANSIENT.has(Number(error?.status ?? error?.statusCode))) throw error;
      await wait(250 * 2 ** retries);
    }
  }
}

export async function commercialProductCheckpoint(auth, input, {
  read,
  loadBatch = authorizedBatch,
  enabled = commercialProductCheckpointsEnabled(),
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  requireThat(enabled, 'Checkpoint commerciali non attivi.', 503);
  requireThat(canReadModule(auth, ['crm_b2b']), 'Modulo CRM non autorizzato.', 403);
  const batch = await loadBatch(auth, input.batchId);
  requireThat(batch.status === 'requested', 'Lotto non aperto alla preparazione.', 409);
  const target = batch.manifest.find(item => item.key === input.artifactKey && item.kind === 'agent');
  const agent = AGENTS.find(item => item.code === input.artifactKey);
  requireThat(agent && target?.network === agent.network && target?.source === agent.source &&
    target.agentCodes?.length === 1 && target.agentCodes[0] === agent.code,
  'Report individuale fuori dal manifest.', 403);
  requireThat(canReadModule(auth, [agent.network === 'ph' ? 'ordini_ph' : 'ordini_pr']), 'Modulo rete non autorizzato.', 403);
  const windows = productWindows(batch.period);
  const pages = fields => auth.admin.from(TABLE).select(fields).eq('batch_id', batch.id).eq('artifact_key', target.key);
  const latest = async stream => must(await pages('page_offset,next_offset')
    .eq('stream', stream).order('page_offset', { ascending: false }).limit(1).maybeSingle());
  const frontier = row => row ? row.next_offset : 0;

  if (input.action === 'progress') {
    requireThat(input.stream === undefined && input.offset === undefined, 'Progress non accetta stream o offset.');
    const streams = await Promise.all(STREAMS.map(async stream => {
      if (!windows[stream]) return { stream, status: 'not_applicable', nextOffset: null };
      const last = await latest(stream), nextOffset = frontier(last);
      return { stream, ...windows[stream], status: nextOffset === null ? 'complete' : last ? 'pending' : 'new', nextOffset };
    }));
    return { batchId: batch.id, artifactKey: target.key, streams };
  }

  requireThat(STREAMS.includes(input.stream) && windows[input.stream], 'Intervallo prodotti non disponibile.');
  if (input.action === 'page') {
    requireThat(Number.isInteger(input.offset) && input.offset >= 0 && input.offset <= MAX_OFFSET &&
      input.offset % PAGE_SIZE === 0, 'Offset non valido.');
    const row = must(await pages('payload').eq('stream', input.stream).eq('page_offset', input.offset).maybeSingle());
    requireThat(row, 'Pagina non ancora acquisita.', 404);
    return row.payload;
  }

  requireThat(input.action === 'advance' && input.offset === undefined, 'Azione checkpoint non valida.');
  const last = await latest(input.stream), offset = frontier(last);
  if (offset === null) return { status: 'complete', stream: input.stream, nextOffset: null };
  requireThat(offset <= MAX_OFFSET, 'Troppe pagine: verifica necessaria.', 409);
  const window = windows[input.stream];
  const response = await commercialCheckpointRead(read, { kind: 'products', agentCode: agent.code, ...window, offset }, wait);
  requireThat(response?.source === agent.source && response.agent?.code === agent.code &&
    response.from === window.from && response.to === window.to &&
    Array.isArray(response.rows) && response.rows.length <= PAGE_SIZE &&
    (response.nextOffset === null || (response.nextOffset === offset + PAGE_SIZE && response.rows.length === PAGE_SIZE)),
  'La pagina non corrisponde alla fonte e al cursore attesi.', 409);
  // Persist one immutable grouped product page. No supplied rows or customers,
  // no write to ERP/CRM, and no retry of a write with an uncertain result.
  const stored = must(await auth.admin.rpc('commercial_report_commit_product_page', {
    p_owner: auth.profile.id, p_batch: batch.id, p_artifact: target.key, p_stream: input.stream,
    p_offset: offset, p_next: response.nextOffset, p_payload: response,
  }));
  requireThat(stored === true || stored === false, 'Checkpoint non confermato. Leggere progress prima di continuare.', 502);
  const saved = await latest(input.stream);
  requireThat(saved && saved.page_offset >= offset, 'Checkpoint non confermato. Leggere progress prima di continuare.', 502);
  return { status: saved.next_offset === null ? 'complete' : 'page_saved', stream: input.stream,
    nextOffset: saved.next_offset };
}
