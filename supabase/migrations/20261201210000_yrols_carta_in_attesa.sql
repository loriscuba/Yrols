-- Pagamenti con carta in attesa (Fineco).
-- Fineco, via PSD2, manda solo i movimenti contabilizzati: una spesa con carta compare tra i movimenti
-- 1-3 giorni dopo (es. pagata il 23/11, registrata il 25/11). Nel frattempo è già scalata dal saldo
-- disponibile (ITAV) ma non da quello contabile (ITBD). Caso reale 01/12/2026: ITAV 1.279,86, ITBD 1.396,05.
-- La vista dei movimenti aggiunge quindi una riga "in attesa" con la differenza, per i conti che non
-- mandano già i propri movimenti in attesa (PDNG, es. Revolut). Sparisce da sola quando la banca registra
-- le spese. Nessun dato salvato o cancellato: cambia solo la lettura.

create or replace view yrols.yrols_transactions with (security_invoker = true) as
  select t.id, t.account_id as "accountId", t.amount::float8 as amount, t.currency, t.booking_date as "bookingDate",
         t.value_date as "valueDate", t.description, t.counterparty, t.status,
         a.name as "accountName", a.bank_name as "bankName"
  from yrols.bank_transactions t left join yrols.bank_accounts a on a.id = t.account_id
  union all
  select 'attesa-' || a.id, a.id, h.diff::float8, a.currency, h.date, h.date,
         case when h.diff < 0
           then 'Spese con carta già autorizzate e scalate dal saldo disponibile: il dettaglio arriva quando la banca le registra (di solito 1-3 giorni).'
           else 'Accrediti già disponibili ma non ancora registrati dalla banca: il dettaglio arriva quando la banca li registra.' end,
         case when h.diff < 0 then 'Pagamenti con carta in attesa' else 'Accrediti in attesa' end,
         'HOLD', a.name, a.bank_name
  from yrols.bank_accounts a
  cross join lateral (
    -- Ultimo giorno (non futuro) con entrambi i saldi del giorno: disponibile e contabile.
    select b.date, max(b.amount) filter (where b.type = 'ITAV') - max(b.amount) filter (where b.type = 'ITBD') as diff
    from yrols.bank_balances b
    where b.account_id = a.id and b.type in ('ITAV', 'ITBD') and b.date <= (now() at time zone 'Europe/Rome')::date
    group by b.date
    having count(distinct b.type) = 2
    order by b.date desc limit 1
  ) h
  where h.diff <> 0
    and h.date >= (now() at time zone 'Europe/Rome')::date - 3
    and not exists (select 1 from yrols.bank_transactions p where p.account_id = a.id and p.status = 'PDNG');

grant select on yrols.yrols_transactions to authenticated;
revoke all on yrols.yrols_transactions from anon;
