-- Saldo corrente: ignora saldi previsionali (FWAV = forward available) e saldi con data futura.
-- Caso reale: Fineco manda un FWAV al 31/12 (327,46) che, essendo il più recente,
-- prendeva il posto dell'ITAV di oggi (1.482,76). I dati restano salvati, cambia solo la lettura.

create or replace function yrols.yrols_balance_usable(t text, d date) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(t, '') not in ('FWAV', 'FWBD') and d <= (now() at time zone 'Europe/Rome')::date
$$;

create or replace view yrols.yrols_accounts with (security_invoker = true) as
  select a.id, a.name, a.bank_name as "bankName", a.iban, a.currency, a.connection_id as "connectionId",
         a.updated_at as "updatedAt", b.amount::float8 as balance, b.type as "balanceType", b.date as "balanceDate"
  from yrols.bank_accounts a
  left join lateral (
    select amount, type, date from yrols.bank_balances bb
    where bb.account_id = a.id and yrols.yrols_balance_usable(bb.type, bb.date)
    order by date desc, yrols.yrols_balance_rank(type) limit 1
  ) b on true;

create or replace function yrols.yrols_history(days int default 180) returns jsonb
language sql stable set search_path = '' as $$
  with per_day as (
    select distinct on (account_id, date) account_id, date, amount
    from yrols.bank_balances where yrols.yrols_balance_usable(type, date)
    order by account_id, date, yrols.yrols_balance_rank(type)
  ), dates as (select distinct date from per_day),
  totals as (
    select d.date, (select coalesce(sum(x.amount), 0) from (
        select distinct on (p.account_id) p.amount from per_day p where p.date <= d.date
        order by p.account_id, p.date desc) x) as total
    from dates d
  )
  select coalesce(jsonb_agg(jsonb_build_object('date', date, 'total', round(total, 2)::float8) order by date), '[]'::jsonb)
  from totals where date >= current_date - days
$$;

create or replace function yrols.yrols_notify_scalable() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v numeric; prev numeric; today date := (now() at time zone 'Europe/Rome')::date;
begin
  if new.last_sync_at is null or new.last_sync_at is not distinct from old.last_sync_at then return null; end if;
  select sum(b.amount) into v from yrols.bank_accounts a
    cross join lateral (select amount from yrols.bank_balances where account_id = a.id and yrols.yrols_balance_usable(type, date)
      order by date desc, yrols.yrols_balance_rank(type) limit 1) b
    where a.source = 'scalable';
  select sum(b.amount) into prev from yrols.bank_accounts a
    cross join lateral (select amount from yrols.bank_balances where account_id = a.id and date < today and yrols.yrols_balance_usable(type, date)
      order by date desc, yrols.yrols_balance_rank(type) limit 1) b
    where a.source = 'scalable';
  if v is null then return null; end if;
  perform yrols.yrols_notify('portafoglio', 'Scalable aggiornato',
    'Valore ' || yrols.yrols_eur(v) || yrols.yrols_eur_delta(v - prev), '/banche', 'scalable:' || today);
  return null;
end $$;
