-- Scalable Capital: un conto per portafoglio anche dopo "Rinnova".
--
-- Fino a oggi l'id dei conti Scalable conteneva il portfolioId restituito dal server MCP, che però cambia a ogni
-- nuovo login: dopo il rinnovo del 21 dic 2026 è nato un secondo "Portafoglio titoli" (e una seconda "Liquidità
-- broker") accanto ai vecchi, fermi al 15 dic. Da ora la funzione yrols-scalable scrive sempre su id fissi
-- (scalable-portafoglio-titoli / -cash, scalable-overnight).
--
-- Questa migrazione unisce i conti esistenti negli id fissi senza perdere nulla:
--   1. crea i conti con l'id fisso (nome e valuta dal conto aggiornato più di recente);
--   2. copia lì tutti i saldi storici dei vecchi conti (se nello stesso giorno ci sono due valori vince il più recente);
--   3. sposta le posizioni del conto aggiornato più di recente (quelle del vecchio sono superate);
--   4. cancella i vecchi conti, ormai vuoti: i loro saldi sono già stati copiati.
-- Si uniscono solo i conti col nome senza etichetta ("Portafoglio titoli", "Liquidità broker"), cioè quelli
-- creati quando c'è un solo portafoglio (il caso di Loris): conti di portafogli diversi non vengono toccati.
-- Si può rieseguire: la seconda volta non trova più nulla da unire.

do $$
declare
  kind text;
  target text;
  latest text;
  label text;
begin
  foreach kind in array array['titoli', 'cash'] loop
    target := 'scalable-portafoglio-' || kind;
    label := case kind when 'titoli' then 'Portafoglio titoli' else 'Liquidità broker' end;
    select id into latest
      from yrols.bank_accounts
     where source = 'scalable' and id like 'scalable-%-' || kind and id <> target and name = label
     order by updated_at desc nulls last
     limit 1;
    continue when latest is null;

    insert into yrols.bank_accounts (id, connection_id, bank_name, name, iban, currency, source, updated_at)
    select target, connection_id, bank_name, name, iban, currency, source, updated_at
      from yrols.bank_accounts where id = latest
    on conflict (id) do nothing;

    -- Saldi: per ogni (tipo, giorno) il valore del conto aggiornato più di recente; quelli già sull'id fisso restano.
    insert into yrols.bank_balances (account_id, type, date, amount, currency)
    select distinct on (b.type, b.date) target, b.type, b.date, b.amount, b.currency
      from yrols.bank_balances b
      join yrols.bank_accounts a on a.id = b.account_id
     where a.source = 'scalable' and a.id like 'scalable-%-' || kind and a.id <> target and a.name = label
     order by b.type, b.date, a.updated_at desc nulls last
    on conflict (account_id, type, date) do nothing;

    if kind = 'titoli' and not exists (select 1 from yrols.investment_holdings where account_id = target) then
      update yrols.investment_holdings set account_id = target where account_id = latest;
    end if;

    delete from yrols.bank_accounts
     where source = 'scalable' and id like 'scalable-%-' || kind and id <> target and name = label
       and id not like 'scalable-overnight%';
  end loop;

  -- Conto overnight (oggi non presente): stesso trattamento verso l'id fisso.
  select id into latest from yrols.bank_accounts
   where source = 'scalable' and id like 'scalable-overnight-%' order by updated_at desc nulls last limit 1;
  if latest is not null then
    insert into yrols.bank_accounts (id, connection_id, bank_name, name, iban, currency, source, updated_at)
    select 'scalable-overnight', connection_id, bank_name, name, iban, currency, source, updated_at
      from yrols.bank_accounts where id = latest
    on conflict (id) do nothing;
    insert into yrols.bank_balances (account_id, type, date, amount, currency)
    select distinct on (b.type, b.date) 'scalable-overnight', b.type, b.date, b.amount, b.currency
      from yrols.bank_balances b join yrols.bank_accounts a on a.id = b.account_id
     where a.id like 'scalable-overnight-%'
     order by b.type, b.date, a.updated_at desc nulls last
    on conflict (account_id, type, date) do nothing;
    delete from yrols.bank_accounts where source = 'scalable' and id like 'scalable-overnight-%';
  end if;
end $$;
