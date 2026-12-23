
alter table public.render_outputs drop constraint render_outputs_kind_check;
alter table public.render_outputs add constraint render_outputs_kind_check check
  (kind in ('preview_480','preview_720','clean_1080','clean_720','photo','poster','thumb'));
alter table public.provider_calls
  add column invoice_ref text check (invoice_ref is null or (btrim(invoice_ref)<>'' and cost_usd is not null and status<>'pending')),
  add column charged_refusal boolean not null default false check (not charged_refusal or (status='failed' and cost_usd>0));
