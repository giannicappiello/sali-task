import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { requireThat } from './commercial-policy.js';

const VERSION = 'progre-ai-1.3.2';
export const TEMPLATE_FILES = Object.freeze({
  'Template_Modello.docx': { bytes: 68933, sha256: 'df5d359c7bbd169f5b9067f5cd50b4a0f78720cc811ff1f1f463b611764d1249' },
  'Template_Istruzioni.docx': { bytes: 12245, sha256: '53e9023768a7337f3bc3df8e381ba06e09432ab39d72523205e5d440379efe22' },
});
const PART_SIZE = 12000; // Multiple of four: each base64 part can be decoded independently.
const metadata = (filename, manifest) => ({
  filename, ...manifest, total: Math.ceil(Math.ceil(manifest.bytes / 3) * 4 / PART_SIZE),
});
export const commercialTemplateManifest = () => ({
  version: VERSION, files: Object.entries(TEMPLATE_FILES).map(([name, meta]) => metadata(name, meta)),
});

export async function readCommercialTemplate(db, filename) {
  requireThat(Object.hasOwn(TEMPLATE_FILES, filename), 'Modello commerciale non riconosciuto.', 400);
  const known = TEMPLATE_FILES[filename];
  const {data, error} = await db.from('commercial_report_template_assets').select('content_base64').eq('filename', filename).maybeSingle();
  requireThat(!error && typeof data?.content_base64 === 'string', 'Modello commerciale ufficiale non disponibile.', 503);
  const base64 = data.content_base64;
  const bytes = Buffer.from(base64, 'base64');
  requireThat(bytes.length === known.bytes && bytes.toString('base64') === base64
    && createHash('sha256').update(bytes).digest('hex') === known.sha256,
  'Integrità del modello commerciale non verificata.', 503);
  return { ...metadata(filename, known), base64 };
}

export async function checkCommercialTemplates(db) {
  for (const {filename} of commercialTemplateManifest().files) await readCommercialTemplate(db, filename);
  return commercialTemplateManifest();
}

export async function commercialTemplatePart(db, {filename, part}) {
  const {base64, ...meta} = await readCommercialTemplate(db, filename);
  requireThat(Number.isInteger(part) && part >= 0 && part < meta.total, 'Parte del modello commerciale non valida.', 400);
  return {version: VERSION, ...meta, part, base64: base64.slice(part * PART_SIZE, (part + 1) * PART_SIZE)};
}
