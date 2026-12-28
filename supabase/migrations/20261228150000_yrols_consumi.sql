-- Consumi (pagina "Consumi"): email con il dettaglio dei consumi dei fornitori di luce e gas
-- (es. Sorgenia "Ecco come hai consumato secondo l'ultima bolletta"). Le scrive la lettura email su
-- GitHub Actions (service_role), una riga per email; il cruscotto le legge soltanto.
-- raw_text tiene il testo della mail (solo nel DB, mai nei log) per rileggerla se il formato cambia.

create table yrols.consumption_reports (
  id bigint generated always as identity primary key,
  message_id text not null unique,
  provider text,
  kind text not null default 'luce' check (kind in ('luce', 'gas')),
  period_from date,
  period_to date,
  bill_total numeric(10,2),
  delta_amount numeric(10,2),
  delta_pct numeric(7,2),
  categories jsonb not null default '[]'::jsonb,
  kwh numeric(10,2),
  smc numeric(10,2),
  subject text,
  received_at timestamptz,
  raw_text text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index consumption_reports_period on yrols.consumption_reports (provider, kind, period_to desc);

alter table yrols.consumption_reports enable row level security;
create policy "solo proprietario" on yrols.consumption_reports for select to authenticated using (yrols.yrols_is_member());
grant select on yrols.consumption_reports to authenticated;
grant all on yrols.consumption_reports to service_role;
grant usage, select on all sequences in schema yrols to authenticated, service_role;
