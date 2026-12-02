-- Official template bytes are provisioned separately after digest verification.
-- No template contents are committed to the public source repository.
create table public.commercial_report_template_assets (
  filename text primary key check (filename in ('Template_Modello.docx','Template_Istruzioni.docx')),
  content_base64 text not null check (char_length(content_base64) between 4 and 100000)
);
alter table public.commercial_report_template_assets enable row level security;
revoke all on table public.commercial_report_template_assets from public, anon, authenticated, service_role;
grant select on table public.commercial_report_template_assets to service_role;
