// Prova lo schema Supabase su un Postgres in memoria (PGlite), con un finto schema "auth".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const dir = new URL("../migrations/", import.meta.url);
const STUB = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('test.jwt', true), ''), '{}')::jsonb $$;
  grant usage on schema auth, public to anon, authenticated, service_role;
  grant execute on function auth.uid(), auth.jwt() to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  insert into auth.users values ('11111111-1111-1111-1111-111111111111'), ('22222222-2222-2222-2222-222222222222');
`;
const LORIS = "11111111-1111-1111-1111-111111111111", OTHER = "22222222-2222-2222-2222-222222222222";

async function setup() {
  const db = new PGlite();
  await db.exec(STUB);
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) await db.exec(readFileSync(new URL(f, dir), "utf8"));
  // Di norma la sessione ha già il codice a 6 cifre (aal2); aal1 = solo password.
  const as = async (role, uid, sql, params, aal = uid ? "aal2" : "") => {
    const jwt = aal ? JSON.stringify({ aal }) : "";
    await db.exec(`reset role; select set_config('test.uid', '${uid ?? ""}', false); select set_config('test.jwt', '${jwt}', false); set role ${role};`);
    try { return (await db.query(sql, params)).rows; } finally { await db.exec("reset role"); }
  };
  return { db, as };
}

const today = new Date().toISOString().slice(0, 10);
const payload = {
  source: "enablebanking", syncedAt: new Date().toISOString(),
  connections: [{ id: "s1", bankName: "Fineco", country: "IT", validUntil: today + "T00:00:00Z", status: "active" }],
  accounts: [{ id: "a1", name: "Conto", bankName: "Fineco", iban: "IT00", currency: "EUR", connectionId: "s1" }],
  balances: [{ accountId: "a1", amount: 1000, type: "CLBD", date: today }, { accountId: "a1", amount: 990, type: "ITAV", date: today }],
  transactions: [{ id: "t1", accountId: "a1", amount: -82.1, currency: "EUR", bookingDate: today, description: "SDD ENEL ENERGIA" }],
};

test("accesso: solo il proprietario, anon non vede nulla", async () => {
  const { as } = await setup();
  assert.deepEqual(await as("authenticated", LORIS, "select yrols.yrols_claim() as ok"), [{ ok: true }]);
  assert.deepEqual(await as("authenticated", OTHER, "select yrols.yrols_claim() as ok"), [{ ok: false }], "il secondo utente non entra");
  await as("authenticated", LORIS, "insert into yrols.reminders (text) values ('prova')");
  assert.equal((await as("authenticated", LORIS, "select * from yrols.reminders")).length, 1);
  assert.equal((await as("authenticated", OTHER, "select * from yrols.reminders")).length, 0);
  await assert.rejects(as("anon", null, "select * from yrols.reminders"));
  await assert.rejects(as("authenticated", OTHER, "insert into yrols.bills (provider, amount, due_date) values ('x', 1, current_date)"));
});

test("login: senza codice a 6 cifre (aal1) il proprietario non vede nulla", async () => {
  const { as } = await setup();
  assert.deepEqual(await as("authenticated", LORIS, "select yrols.yrols_claim() as ok", [], "aal1"), [{ ok: false }], "con la sola password non diventa proprietario");
  assert.deepEqual(await as("authenticated", LORIS, "select yrols.yrols_claim() as ok"), [{ ok: true }]);
  await as("authenticated", LORIS, "insert into yrols.reminders (text) values ('segreto')");
  assert.equal((await as("authenticated", LORIS, "select * from yrols.reminders", [], "aal1")).length, 0, "aal1 non legge");
  await assert.rejects(as("authenticated", LORIS, "insert into yrols.reminders (text) values ('x')", [], "aal1"), "aal1 non scrive");
  assert.deepEqual(await as("authenticated", LORIS, "select yrols.yrols_is_member() m", [], "aal1"), [{ m: false }]);
  assert.deepEqual(await as("authenticated", LORIS, "select yrols.yrols_claim() as ok", [], "aal1"), [{ ok: false }]);
  assert.equal((await as("authenticated", LORIS, "select * from yrols.reminders")).length, 1, "aal2 legge");
});

test("sync bancaria: solo service_role, upsert, saldo preferito e bollette pagate", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  await as("authenticated", LORIS, "insert into yrols.bills (provider, kind, amount, due_date) values ('Enel Energia', 'luce', 82.10, current_date)");
  await assert.rejects(as("authenticated", LORIS, "select yrols.yrols_bank_sync($1)", [payload]));
  await assert.rejects(as("anon", null, "select yrols.yrols_bank_sync($1)", [payload]));
  const [{ r }] = await as("service_role", null, "select yrols.yrols_bank_sync($1) r", [payload]);
  assert.deepEqual(r, { ok: true, connections: 1, accounts: 1, balances: 2, transactions: 1, billsMatched: 1 });
  await as("service_role", null, "select yrols.yrols_bank_sync($1)", [payload]);
  const acc = await as("authenticated", LORIS, "select * from yrols.yrols_accounts");
  assert.equal(acc.length, 1);
  assert.equal(acc[0].balance, 990);
  assert.equal((await as("authenticated", LORIS, "select * from yrols.yrols_transactions")).length, 1);
  assert.equal((await as("authenticated", OTHER, "select * from yrols.yrols_transactions")).length, 0);
  const [{ paid_at }] = await as("authenticated", LORIS, "select paid_at::text from yrols.bills");
  assert.equal(paid_at, today);
  await assert.rejects(as("service_role", null, "select yrols.yrols_bank_sync($1)", [{ transactions: [{ id: "x", accountId: "a1", amount: "1", bookingDate: today }] }]), /amount/);
});

test("panoramica e ricorrenze", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  await as("service_role", null, "select yrols.yrols_bank_sync($1)", [payload]);
  await as("authenticated", LORIS, "insert into yrols.deadlines (title, category, due_date, recurrence) values ('Bollo auto', 'auto', '2026-01-31', 'monthly')");
  await as("authenticated", LORIS, "update yrols.deadlines set done_at = current_date");
  const ds = await as("authenticated", LORIS, "select due_date::text d, done_at from yrols.deadlines order by id");
  assert.deepEqual(ds.map((x) => x.d), ["2026-01-31", "2026-02-28"]);
  const [{ o }] = await as("authenticated", LORIS, "select yrols.yrols_overview() o");
  assert.equal(o.netWorth, 990);
  assert.equal(o.last30.expenses, 82.1);
  assert.ok(o.agenda.some((a) => a.type === "consent"));
  // Una banca collegata senza conti (abbandonata) non genera il promemoria di rinnovo
  await as("service_role", null, "select yrols.yrols_bank_sync($1)", [{ connections: [{ id: "s2", bankName: "Abbandonata", validUntil: today + "T00:00:00Z" }] }]);
  const [{ o2 }] = await as("authenticated", LORIS, "select yrols.yrols_overview() o2");
  assert.equal(o2.agenda.filter((a) => a.type === "consent").length, 1);
  assert.equal(o.history.at(-1).total, 990);
  const [{ e }] = await as("authenticated", OTHER, "select yrols.yrols_overview() e");
  assert.equal(e.netWorth, 0, "un estraneo vede tutto vuoto");
});

test("proposte da email", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  await as("service_role", null, "insert into yrols.email_suggestions (message_id, subject, kind, provider, bill_kind, amount, due_date) values ('<m1>', 'Bolletta', 'bill', 'Hera', 'gas', 96.40, '2026-11-16')");
  const [{ r }] = await as("authenticated", LORIS, "select yrols.yrols_accept_suggestion(1, '{\"amount\":\"96,50\"}') r");
  const bills = await as("authenticated", LORIS, "select provider, amount::float8 a from yrols.bills");
  assert.deepEqual(bills, [{ provider: "Hera", a: 96.5 }]);
  assert.ok(r.id);
  await assert.rejects(as("authenticated", LORIS, "select yrols.yrols_accept_suggestion(1)"), /già gestita/);
});

test("Gmail collegata: token invisibile al cruscotto, stato senza segreti", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  await as("service_role", null, "insert into yrols.email_accounts (email, refresh_token, scope) values ('io@gmail.com', 'segreto', 'gmail.readonly')");
  await assert.rejects(as("authenticated", LORIS, "select refresh_token from yrols.email_accounts"), /permission denied/);
  await assert.rejects(as("anon", null, "select * from yrols.email_accounts"));
  await assert.rejects(as("authenticated", LORIS, "insert into yrols.email_auth_pending (state) values ('gm-x')"), /permission denied/);
  const [{ s }] = await as("authenticated", LORIS, "select yrols.yrols_email_status() s");
  assert.equal(s.account.email, "io@gmail.com");
  assert.equal(s.account.status, "active");
  assert.ok(!JSON.stringify(s).includes("segreto"), "il token non esce mai");
  const [{ o }] = await as("authenticated", OTHER, "select yrols.yrols_email_status() o");
  assert.equal(o, null, "un estraneo non vede la casella");
  await assert.rejects(as("anon", null, "select yrols.yrols_email_status()"));
});

test("fatture: niente doppioni tra PDF caricato e proposta email", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  // La mail arriva prima, senza PDF: resta una proposta.
  await as("service_role", null, "insert into yrols.email_suggestions (message_id, subject, kind, provider, bill_kind, amount, due_date) values ('<f1>', 'Conto Fastweb', 'bill', 'Fastweb', 'internet', 42.19, '2026-11-25')");
  const inv = { provider: "Fastweb", kind: "internet", amount: "42,19", dueDate: "2026-11-25", invoiceNumber: "M000000001", issueDate: "2026-11-01",
    periodFrom: "2026-10-01", periodTo: "2026-10-31", filePath: "manuale/x.pdf", source: "pdf", items: [{ description: "Canone", amount: 42.19, vat: 22 }] };
  const [{ r }] = await as("authenticated", LORIS, "select yrols.yrols_save_invoice($1) r", [inv]);
  assert.equal(r.merged, false);
  const [{ status, created_id }] = await as("authenticated", LORIS, "select status, created_id from yrols.email_suggestions");
  assert.equal(status, "accepted", "la proposta email della stessa fattura si chiude da sola");
  assert.equal(Number(created_id), Number(r.id));
  // Ricaricare lo stesso PDF completa la bolletta esistente.
  const [{ r: r2 }] = await as("authenticated", LORIS, "select yrols.yrols_save_invoice($1) r", [{ ...inv, notes: "ricaricata" }]);
  assert.deepEqual([r2.merged, Number(r2.id)], [true, Number(r.id)]);
  // Una bolletta inserita a mano senza numero viene completata dal PDF.
  await as("authenticated", LORIS, "insert into yrols.bills (provider, kind, amount, due_date) values ('Enel Energia', 'luce', 80, '2026-12-10')");
  const [{ r: r3 }] = await as("authenticated", LORIS, "select yrols.yrols_save_invoice($1) r", [{ provider: "enel energia", amount: 80, dueDate: "2026-12-10", invoiceNumber: "E1", filePath: "manuale/e.pdf" }]);
  assert.equal(r3.merged, true);
  const bills = await as("authenticated", LORIS, "select provider, invoice_number n, file_path f, source, jsonb_array_length(items) i from yrols.bills order by id");
  assert.deepEqual(bills, [
    { provider: "Fastweb", n: "M000000001", f: "manuale/x.pdf", source: "pdf", i: 1 },
    { provider: "Enel Energia", n: "E1", f: "manuale/e.pdf", source: "manuale", i: null },
  ]);
  await assert.rejects(as("authenticated", OTHER, "select yrols.yrols_save_invoice($1)", [inv]));
  await assert.rejects(as("anon", null, "select yrols.yrols_save_invoice($1)", [inv]));
  // Proposta email con PDF allegato: accettandola la bolletta eredita numero, voci e PDF.
  await as("service_role", null, "insert into yrols.email_suggestions (message_id, subject, kind, provider, bill_kind, amount, due_date, invoice_number, file_path) values ('<f2>', 'Fattura', 'bill', 'A2A', 'luce', 50, '2027-01-10', 'A9', 'email/a.pdf')");
  const [{ id }] = await as("authenticated", LORIS, "select id from yrols.email_suggestions where message_id = '<f2>'");
  await as("authenticated", LORIS, "select yrols.yrols_accept_suggestion($1)", [id]);
  const [a2a] = await as("authenticated", LORIS, "select invoice_number n, file_path f, source from yrols.bills where provider = 'A2A'");
  assert.deepEqual(a2a, { n: "A9", f: "email/a.pdf", source: "email" });
});

test("fornitori: solo membri, chiave unica, updated_at aggiornato", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  await as("authenticated", LORIS, "insert into yrols.suppliers (key, name, kind, monthly, direct_debit) values ('fastweb', 'Fastweb', 'internet', 37.9, true)");
  await assert.rejects(as("authenticated", LORIS, "insert into yrols.suppliers (key, name) values ('fastweb', 'Doppione')"));
  await assert.rejects(as("authenticated", LORIS, "insert into yrols.suppliers (key, name, kind) values ('x', 'X', 'pizza')"));
  await assert.rejects(as("authenticated", LORIS, "insert into yrols.suppliers (key, name) values ('Spazi Vietati', 'X')"));
  assert.equal((await as("authenticated", OTHER, "select * from yrols.suppliers")).length, 0);
  await assert.rejects(as("anon", null, "select * from yrols.suppliers"));
  const [before] = await as("authenticated", LORIS, "select updated_at from yrols.suppliers");
  await new Promise((r) => setTimeout(r, 20));
  await as("authenticated", LORIS, "update yrols.suppliers set status = 'nascosto'");
  const [after] = await as("authenticated", LORIS, "select status, updated_at from yrols.suppliers");
  assert.equal(after.status, "nascosto");
  assert.ok(after.updated_at > before.updated_at);
});

test("risparmio: offerte salvate dal controllo settimanale, stato conservato, solo membri", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  const offer = (o) => ({ category: "luce", provider: "Octopus Energy", name: "Flex", priceType: "variabile", monthlyCost: 41.5,
    currentMonthly: 49.2, currentProvider: "Sorgenia", priceDetails: "PUN + 0,0088 €/kWh", url: "https://example.org/o", source: "Selectra", ...o });
  const run1 = { sources: ["Selectra"], summary: "prova", offers: [offer({}), offer({ category: "internet", provider: "Iliad", name: "Box", monthlyCost: 24.99 })] };
  const [{ r }] = await as("service_role", null, "select yrols.yrols_save_offers($1) r", [run1]);
  assert.equal(r.offers, 2);
  // Loris la segna come vista e nasconde quella internet.
  await as("authenticated", LORIS, "update yrols.saving_offers set status = case category when 'luce' then 'vista' else 'nascosta' end");
  // Settimana dopo controllo solo la luce: Octopus cala di prezzo (torna "nuova"), internet non controllata resta com'era.
  const run2 = { sources: ["Selectra"], offers: [offer({ monthlyCost: 38 }), offer({ provider: "Edison", name: "Web Luce", monthlyCost: 45 })] };
  await as("authenticated", LORIS, "select yrols.yrols_save_offers($1)", [run2]);
  const rows = await as("authenticated", LORIS, "select category, provider, monthly_cost::float m, status, active from yrols.saving_offers order by id");
  assert.deepEqual(rows, [
    { category: "luce", provider: "Octopus Energy", m: 38, status: "nuova", active: true },
    { category: "internet", provider: "Iliad", m: 24.99, status: "nascosta", active: true },
    { category: "luce", provider: "Edison", m: 45, status: "nuova", active: true },
  ]);
  // Un controllo luce senza Edison la spegne.
  await as("service_role", null, "select yrols.yrols_save_offers($1)", [{ offers: [offer({ monthlyCost: 38 })] }]);
  assert.deepEqual((await as("authenticated", LORIS, "select active from yrols.saving_offers where provider = 'Edison'"))[0], { active: false });
  // Profilo: una riga sola, modificabile ma non eliminabile.
  await as("authenticated", LORIS, "update yrols.saving_profile set kwh_year = 2200");
  await assert.rejects(as("authenticated", LORIS, "delete from yrols.saving_profile"));
  await assert.rejects(as("authenticated", LORIS, "select yrols.yrols_save_offers($1)", [{ offers: [offer({ url: "http://x" })] }]));
  assert.equal((await as("authenticated", OTHER, "select * from yrols.saving_offers")).length, 0);
  await assert.rejects(as("anon", null, "select * from yrols.saving_offers"));
  await assert.rejects(as("anon", null, "select yrols.yrols_save_offers($1)", [run1]));
  // Prezzo promozionale: si salva anche il prezzo a regime e la durata della promo.
  await as("service_role", null, "select yrols.yrols_save_offers($1)", [{ offers: [offer({ category: "internet", provider: "Beactive", name: "Fiber", monthlyCost: 15.5, regularCost: 25.9, promoMonths: 6 })] }]);
  assert.deepEqual((await as("authenticated", LORIS, "select regular_cost::float r, promo_months p from yrols.saving_offers where provider = 'Beactive'"))[0], { r: 25.9, p: 6 });
  await assert.rejects(as("service_role", null, "select yrols.yrols_save_offers($1)", [{ offers: [offer({ promoMonths: 0 })] }]));
});

test("bollette dalle aree clienti: coda in sola lettura, origine 'portale' ammessa", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  const sha = "a".repeat(64);
  await as("service_role", null, "insert into yrols.portal_files (sha256, provider, file_path) values ($1, 'Fastweb', 'portale/x.pdf')", [sha]);
  assert.equal((await as("authenticated", LORIS, "select * from yrols.portal_files")).length, 1);
  assert.equal((await as("authenticated", OTHER, "select * from yrols.portal_files")).length, 0);
  await assert.rejects(as("authenticated", LORIS, "insert into yrols.portal_files (sha256, file_path) values ($1, 'x')", ["b".repeat(64)]), "solo la funzione mette in coda");
  await assert.rejects(as("service_role", null, "insert into yrols.portal_files (sha256, file_path) values ($1, 'y')", [sha]), "lo stesso PDF una volta sola");
  const [r] = await as("service_role", null, `select yrols.yrols_save_invoice('{"provider":"Fastweb","amount":42.19,"dueDate":"2026-12-25","invoiceNumber":"P1","filePath":"portale/x.pdf","source":"portale"}'::jsonb) as r`);
  assert.equal(r.r.merged, false);
  assert.deepEqual(await as("authenticated", LORIS, "select source from yrols.bills"), [{ source: "portale" }]);
});

test("scontrini: collegati in automatico al movimento con lo stesso importo, solo membri", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  // Due scontrini dello stesso importo: ognuno prende il suo movimento, prima quello che cita il negozio.
  await as("authenticated", LORIS, "insert into yrols.receipts (store, purchase_date, total) values ('Tigullio Carni srl', '2026-11-16', 23.13), ('Bar Sport', '2026-11-16', 23.13), ('Panetteria', '2026-11-16', 4.20)");
  assert.equal((await as("authenticated", OTHER, "select * from yrols.receipts")).length, 0);
  await assert.rejects(as("anon", null, "select * from yrols.receipts"));
  const sync = (transactions) => as("service_role", null, "select yrols.yrols_bank_sync($1)", [{
    source: "enablebanking", accounts: [{ id: "rev", name: "Revolut", bankName: "Revolut" }], transactions }]);
  await sync([
    { id: "x1", accountId: "rev", amount: -23.13, bookingDate: "2026-11-17", description: "Bar Sport" },
    { id: "x2", accountId: "rev", amount: -23.13, bookingDate: "2026-11-18", description: "Tigullio Carni" },
    { id: "x3", accountId: "rev", amount: 23.13, bookingDate: "2026-11-16", description: "Rimborso" },
    { id: "x4", accountId: "rev", amount: -4.20, bookingDate: "2026-11-30", description: "Panetteria" },
  ]);
  const rows = await as("authenticated", LORIS, `select store, match, tx->>'id' tx from yrols.yrols_receipts order by id`);
  assert.deepEqual(rows, [
    { store: "Tigullio Carni srl", match: "auto", tx: "x2" },
    { store: "Bar Sport", match: "auto", tx: "x1" },
    { store: "Panetteria", match: null, tx: null },
  ], "troppo tardi per la panetteria: resta da collegare");
  // Proposte per il collegamento a mano: l'importo vicino entro 3 giorni compare, quelli già usati no.
  await sync([{ id: "x5", accountId: "rev", amount: -4.5, bookingDate: "2026-11-17", description: "Forno" }]);
  const [{ id }] = await as("authenticated", LORIS, "select id from yrols.receipts where store = 'Panetteria'");
  const [{ c }] = await as("authenticated", LORIS, "select yrols.yrols_receipt_candidates($1) c", [id]);
  assert.deepEqual(c.map((t) => [t.id, t.exact]), [["x5", false]]);
  // Scollegato dall'utente: la sincronizzazione non lo ricollega.
  await as("authenticated", LORIS, "update yrols.receipts set tx_account_id = null, tx_id = null, match = 'nessuno' where store = 'Bar Sport'");
  await sync([{ id: "x1", accountId: "rev", amount: -23.13, bookingDate: "2026-11-17", description: "Bar Sport" }]);
  assert.deepEqual(await as("authenticated", LORIS, "select match, tx_id from yrols.receipts where store = 'Bar Sport'"), [{ match: "nessuno", tx_id: null }]);
  // Listino supermercati: solo membri.
  await as("authenticated", LORIS, "insert into yrols.grocery_prices (store, product, price) values ('Lidl', 'Banane', 1.49)");
  assert.equal((await as("authenticated", OTHER, "select * from yrols.grocery_prices")).length, 0);
});

test("Scalable: token invisibili, stato senza segreti, posizioni solo ai membri", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  const [{ n }] = await as("authenticated", LORIS, "select yrols.yrols_scalable_status() is null as n");
  assert.equal(n, true, "prima del collegamento non c'è stato");
  await as("service_role", null, `insert into yrols.scalable_auth (client_id, redirect_uri, refresh_token, access_token, status, logged_in_at)
    values ('cli', 'https://x/cb/', 'rt-segreto', 'at-segreto', 'active', now())`);
  await assert.rejects(as("authenticated", LORIS, "select refresh_token from yrols.scalable_auth"), /permission denied/);
  await assert.rejects(as("authenticated", LORIS, "insert into yrols.scalable_auth_pending (state, code_verifier) values ('sc-x', 'v')"), /permission denied/);
  await assert.rejects(as("anon", null, "select yrols.yrols_scalable_status()"));
  const [{ s }] = await as("authenticated", LORIS, "select yrols.yrols_scalable_status() s");
  assert.equal(s.status, "active");
  assert.ok(s.expiresAt, "scadenza stimata a 7 giorni");
  assert.ok(!JSON.stringify(s).includes("segreto"), "i token non escono mai");
  const [{ o }] = await as("authenticated", OTHER, "select yrols.yrols_scalable_status() o");
  assert.equal(o, null);

  await as("service_role", null, "insert into yrols.bank_accounts (id, connection_id, bank_name, name, source) values ('scalable-p-titoli', 'scalable', 'Scalable Capital', 'Portafoglio titoli', 'scalable')");
  await as("service_role", null, "insert into yrols.bank_balances (account_id, type, date, amount) values ('scalable-p-titoli', 'VALU', current_date, 1005)");
  await as("service_role", null, "insert into yrols.investment_holdings (account_id, isin, name, quantity, price, value) values ('scalable-p-titoli', 'IE00B4L5Y983', 'ETF', 10, 100.5, 1005)");
  assert.equal((await as("authenticated", LORIS, "select * from yrols.investment_holdings")).length, 1);
  assert.equal((await as("authenticated", OTHER, "select * from yrols.investment_holdings")).length, 0);
  await assert.rejects(as("anon", null, "select * from yrols.investment_holdings"));
  const [{ b }] = await as("authenticated", LORIS, `select balance b from yrols.yrols_accounts where id = 'scalable-p-titoli'`);
  assert.equal(Number(b), 1005, "il valore del portafoglio entra tra i conti e nel patrimonio");
});

test("fondi: NAV dalla Action, rate PAC al primo NAV utile, correzione dal cruscotto", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  // Dati inventati (repo pubblico).
  await as("service_role", null, `insert into yrols.funds (id, isin, name, quantity, cost, pac_amount, pac_day, pac_paid, pac_total, pac_next)
    values ('fondo-x', 'IE0000000001', 'Fondo di prova', 10, 1000, 50, 20, 5, 999, '2026-11-20')`);
  await assert.rejects(as("authenticated", LORIS, "select yrols.yrols_fund_sync('{}'::jsonb)"), /permission denied/);
  await assert.rejects(as("authenticated", LORIS, "update yrols.funds set quantity = 1"), /permission denied/);

  const sync = async (navs) => (await as("service_role", null, "select yrols.yrols_fund_sync($1::jsonb) r", [JSON.stringify({ navs })]))[0].r;
  let r = await sync([{ isin: "IE0000000001", date: "2026-11-18", nav: 200, source: "fam" }]);
  assert.equal(r.pac, 0, "la rata del 20 aspetta un NAV dal 20 in poi");
  let [a] = await as("authenticated", LORIS, "select balance, \"bankName\", \"balanceDate\" from yrols.yrols_accounts where id = 'fondo-x'");
  assert.equal(Number(a.balance), 2000);
  assert.equal(a.bankName, "Fineco");

  // Il 20 è sabato: niente NAV, si usa il primo successivo (23). Richiamare non ricompra.
  r = await sync([{ isin: "IE0000000001", date: "2026-11-23", nav: 250, source: "ft" }]);
  assert.equal(r.pac, 1);
  r = await sync([{ isin: "IE0000000001", date: "2026-11-23", nav: 250, source: "fam" }]);
  assert.equal(r.pac, 0);
  let [f] = await as("authenticated", LORIS, "select quantity, cost, pac_paid, pac_next::text, last_nav_date::text from yrols.funds");
  assert.equal(Number(f.quantity), 10.2);
  assert.equal(Number(f.cost), 1050);
  assert.equal(f.pac_paid, 6);
  assert.equal(f.pac_next, "2026-12-20");
  assert.equal(f.last_nav_date, "2026-11-23");
  [a] = await as("authenticated", LORIS, "select balance from yrols.yrols_accounts where id = 'fondo-x'");
  assert.equal(Number(a.balance), 2550);
  const [p] = await as("authenticated", LORIS, "select nav_date::text, quantity from yrols.fund_pac_purchases");
  assert.equal(p.nav_date, "2026-11-23");
  assert.equal(Number(p.quantity), 0.2);
  const [h] = await as("authenticated", LORIS, "select quantity, value from yrols.investment_holdings where account_id = 'fondo-x'");
  assert.equal(Number(h.value), 2550);
  assert.equal((await as("authenticated", OTHER, "select * from yrols.funds")).length, 0);
  await assert.rejects(as("anon", null, "select * from yrols.fund_navs"));

  // Correzione con i dati di Fineco: quote e carico sostituiti, valore ricalcolato col NAV.
  await assert.rejects(as("authenticated", OTHER, `select yrols.yrols_fund_update('fondo-x', '{"quantity": 1}'::jsonb)`), /non autorizzato/);
  await as("authenticated", LORIS, `select yrols.yrols_fund_update('fondo-x', '{"quantity": 12, "cost": 1100, "pacNext": "2026-12-20"}'::jsonb)`);
  [a] = await as("authenticated", LORIS, "select balance from yrols.yrols_accounts where id = 'fondo-x'");
  assert.equal(Number(a.balance), 3000);
});

test("fondo pensione: Excel dei versamenti, sintesi PDF e stima tra le due", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  const imp = async (data, uid = LORIS) => (await as("authenticated", uid, "select yrols.yrols_pension_import('fgp', $1::jsonb) r", [JSON.stringify(data)]))[0].r;
  const c = (year, period, total, status = "Quotato") => ({ year, period, total, employee: total / 4, employer: total / 4, tfr: total / 2, status, kind: "Contributo" });

  await assert.rejects(imp({ contributions: [c(2026, 1, 100)] }, OTHER), /non autorizzato/);
  await assert.rejects(imp({}), /nessun dato/);

  // Solo Excel, nessuna sintesi: il totale è il versato, stimato.
  let r = await imp({ name: "Fondo di prova", contributions: [c(2026, 2, 300, "Spesato"), c(2026, 1, 200), c(2026, 1, 100)] });
  assert.equal(r.contributions, 3);
  assert.equal(Number(r.paid), 600);
  assert.equal(r.estimated, true);

  // Sintesi PDF: totale esatto con quote e rendimento.
  r = await imp({ position: { date: "2026-03-05", paid: 600, result: 50, total: 650, comparto: "Dinamico", units: 20, unitValue: 15,
    unitValueDate: "2026-02-28", invested: 300, pending: 350, allocation: { Azioni: 60 } } });
  assert.equal(Number(r.total), 650);
  assert.equal(r.estimated, false);

  // Nuovo Excel il mese dopo (versamenti saliti a 900): totale stimato = 650 + 300.
  r = await imp({ contributions: [c(2026, 3, 300), c(2026, 2, 300), c(2026, 1, 200), c(2026, 1, 100)] });
  assert.equal(Number(r.total), 950);
  assert.equal(r.estimated, true);
  const rowsNow = await as("authenticated", LORIS, "select seq, year, period, total from yrols.pension_contributions order by seq");
  assert.equal(rowsNow.length, 4, "l'Excel sostituisce la storia salvata");

  // Una sintesi più vecchia non sovrascrive; una più nuova torna esatta.
  await imp({ position: { date: "2026-01-10", paid: 300, result: 1, total: 301 } });
  let [f] = await as("authenticated", LORIS, "select total, pdf_date::text, comparto from yrols.pension_funds");
  assert.equal(Number(f.total), 950);
  assert.equal(f.pdf_date, "2026-03-05");
  r = await imp({ position: { date: "2026-04-05", paid: 900, result: 80, total: 980, units: 60, unitValue: 16, invested: 960, pending: 20 } });
  assert.equal(Number(r.total), 980);
  assert.equal(r.estimated, false);
  [f] = await as("authenticated", LORIS, "select paid, units, comparto, allocation from yrols.pension_funds");
  assert.equal(Number(f.paid), 900);
  assert.equal(Number(f.units), 60);
  assert.equal(f.comparto, "Dinamico", "il comparto resta se il PDF non lo ripete");
  assert.deepEqual(f.allocation, { Azioni: 60 });
  const hist = await as("authenticated", LORIS, "select date::text, total, estimated from yrols.pension_history order by date");
  assert.deepEqual(hist.filter((h) => !h.estimated).map((h) => [h.date, Number(h.total)]), [["2026-03-05", 650], ["2026-04-05", 980]]);

  // Accessi: nessuna scrittura diretta, nessuna lettura per altri o anon.
  await assert.rejects(as("authenticated", LORIS, "delete from yrols.pension_contributions"), /permission denied/);
  assert.equal((await as("authenticated", OTHER, "select * from yrols.pension_funds")).length, 0);
  await assert.rejects(as("anon", null, "select * from yrols.pension_history"));
});

test("notifiche: movimenti, fondi, Scalable, fondo pensione e offerte, solo membri, niente doppioni", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  const list = async () => as("authenticated", LORIS, "select kind, title, body, url from yrols.notifications order by id");

  // Movimenti: uno nuovo notificato, lo stesso risincronizzato no, uno vecchio (storico) no.
  const old = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const tx = (o) => ({ ...payload, transactions: [{ ...payload.transactions[0], ...o }] });
  await as("service_role", null, "select yrols.yrols_bank_sync($1)", [tx({ status: "PDNG" })]);
  await as("service_role", null, "select yrols.yrols_bank_sync($1)", [tx({})]);
  await as("service_role", null, "select yrols.yrols_bank_sync($1)", [tx({ id: "t-old", bookingDate: old })]);
  // Lo stesso movimento contabilizzato con un altro id non si ripete.
  await as("service_role", null, "select yrols.yrols_bank_sync($1)", [tx({ id: "t1-book" })]);
  await as("service_role", null, "select yrols.yrols_bank_sync($1)", [tx({ id: "t2", amount: 1500, description: "STIPENDIO" })]);
  let n = await list();
  assert.deepEqual(n, [
    { kind: "movimento", title: "Uscita 82,10 €", body: "SDD ENEL ENERGIA · Fineco · in attesa", url: "/banche" },
    { kind: "movimento", title: "Entrata 1.500,00 €", body: "STIPENDIO · Fineco", url: "/banche" },
  ]);

  // Fondo PAC: notifica al nuovo NAV, non quando il NAV non cambia.
  await as("service_role", null, `insert into yrols.funds (id, isin, name, quantity, cost, pac_amount, pac_day, pac_paid, pac_total, pac_next)
    values ('fondo-x', 'IE0000000001', 'Fondo PAC', 10, 1000, 0, null, 0, null, null)`);
  const sync = (navs) => as("service_role", null, "select yrols.yrols_fund_sync($1::jsonb)", [JSON.stringify({ navs })]);
  await sync([{ isin: "IE0000000001", date: "2026-11-18", nav: 200, source: "fam" }]);
  await sync([{ isin: "IE0000000001", date: "2026-11-18", nav: 200, source: "fam" }]);
  await sync([{ isin: "IE0000000001", date: "2026-11-19", nav: 210, source: "fam" }]);
  n = (await list()).filter((x) => x.kind === "portafoglio");
  assert.deepEqual(n.map((x) => x.body), ["Valore 2.000,00 € · NAV del 18/11", "Valore 2.100,00 € (+100,00 €) · NAV del 19/11"]);

  // Scalable: una al giorno, col valore del portafoglio.
  await as("service_role", null, "insert into yrols.bank_accounts (id, bank_name, name, source) values ('sc-titoli', 'Scalable Capital', 'Titoli', 'scalable')");
  await as("service_role", null, "insert into yrols.bank_balances (account_id, type, date, amount) values ('sc-titoli', 'VALU', current_date - 1, 1000), ('sc-titoli', 'VALU', current_date, 1012.5)");
  await as("service_role", null, "insert into yrols.scalable_auth (client_id, redirect_uri, status) values ('c', 'https://x/', 'active')");
  await as("service_role", null, "update yrols.scalable_auth set last_sync_at = now()");
  await as("service_role", null, "update yrols.scalable_auth set last_sync_at = now() + interval '1 hour'");
  n = (await list()).filter((x) => x.title === "Scalable aggiornato");
  assert.equal(n.length, 1);
  assert.equal(n[0].body, "Valore 1.012,50 € (+12,50 €)");

  // Fondo pensione.
  await as("service_role", null, "insert into yrols.pension_funds (id, name, paid, total) values ('fgp', 'Fondo', 1000, 1100)");
  await as("service_role", null, "update yrols.pension_funds set total = 1150, paid = 1050");
  n = (await list()).filter((x) => x.url === "/fondo-pensione");
  assert.deepEqual(n.map((x) => x.body), ["Totale 1.100,00 €", "Totale 1.150,00 € (+50,00 €)"]);

  // Offerte: solo quelle che fanno risparmiare, e di nuovo se il prezzo scende.
  const offer = (o) => ({ category: "luce", provider: "Octopus", name: "Flex", monthlyCost: 41.5, currentMonthly: 49.2, source: "Selectra", ...o });
  await as("service_role", null, "select yrols.yrols_save_offers($1)", [{ offers: [offer({}), offer({ provider: "Cara", monthlyCost: 60 })] }]);
  await as("service_role", null, "select yrols.yrols_save_offers($1)", [{ offers: [offer({})] }]);
  await as("authenticated", LORIS, "update yrols.saving_offers set status = 'vista'");
  await as("service_role", null, "select yrols.yrols_save_offers($1)", [{ offers: [offer({ monthlyCost: 38 })] }]);
  n = (await list()).filter((x) => x.kind === "offerta");
  assert.deepEqual(n.map((x) => x.body), ["Flex a 41,50 €/mese · risparmi 7,70 €/mese", "Flex a 38,00 €/mese · risparmi 11,20 €/mese"]);
  assert.equal(n[0].title, "Nuova offerta luce: Octopus");

  // Letture: solo il proprietario; può segnarle lette ma non cambiarle né crearle.
  assert.equal((await as("authenticated", OTHER, "select * from yrols.notifications")).length, 0);
  await assert.rejects(as("anon", null, "select * from yrols.notifications"));
  await assert.rejects(as("authenticated", LORIS, "update yrols.notifications set title = 'x'"), /permission denied/);
  await assert.rejects(as("authenticated", LORIS, "insert into yrols.notifications (kind, title) values ('offerta', 'x')"), /permission denied/);
  await assert.rejects(as("authenticated", OTHER, "select yrols.yrols_notifications_read()"), /non autorizzato/);
  const [{ r }] = await as("authenticated", LORIS, "select yrols.yrols_notifications_read() r");
  assert.equal(r, 9);
  assert.equal((await as("authenticated", LORIS, "select * from yrols.notifications where read_at is null")).length, 0);

  // Push: chiavi e gettone solo a service_role; iscrizioni solo al proprietario; invio preso una volta sola.
  await assert.rejects(as("authenticated", LORIS, "select * from yrols.push_config"), /permission denied/);
  await assert.rejects(as("authenticated", LORIS, "select yrols.yrols_push_claim()"), /permission denied/);
  await as("authenticated", LORIS, "insert into yrols.push_subscriptions (endpoint, p256dh, auth) values ('https://push.example/1', 'k', 'a')");
  await assert.rejects(as("authenticated", OTHER, "insert into yrols.push_subscriptions (endpoint, p256dh, auth) values ('https://push.example/2', 'k', 'a')"));
  await assert.rejects(as("authenticated", LORIS, "insert into yrols.push_subscriptions (endpoint, p256dh, auth) values ('http://push.example/3', 'k', 'a')"));
  assert.equal((await as("authenticated", OTHER, "select * from yrols.push_subscriptions")).length, 0);
  // Con un'iscrizione il trigger prova a chiamare yrols-push: qui pg_net non c'è e non deve dare errore.
  await as("service_role", null, "select yrols.yrols_bank_sync($1)", [tx({ id: "t3", amount: -5, description: "CAFFE" })]);
  assert.equal((await as("service_role", null, "select * from yrols.yrols_push_claim()")).length, 10);
  assert.equal((await as("service_role", null, "select * from yrols.yrols_push_claim()")).length, 0);
});

test("notifiche: giroconti tra i propri conti senza notifica, movimenti esterni sì", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  const titles = async () => (await as("authenticated", LORIS, "select title || ' ' || body t from yrols.notifications order by id")).map((r) => r.t);
  const sync = (transactions, accounts = []) => as("service_role", null, "select yrols.yrols_bank_sync($1)", [{ source: "enablebanking", accounts, transactions }]);
  const t = (id, accountId, amount, description, counterparty) => ({ id, accountId, amount, bookingDate: today, description, counterparty });
  const acc = [{ id: "rev", bankName: "Revolut", name: "Personale" }, { id: "joint", bankName: "Revolut", name: "Cointestato" }, { id: "fin", bankName: "Fineco", name: "Conto" }];

  // Stessa lettura: le due metà del giroconto e uno spostamento tra salvadanai non notificano; il bar sì.
  await sync([
    t("g1", "rev", -400, "To Conto cointestato", "Cointestato"), t("g2", "joint", 400, "From Personale", "Personale"),
    t("p1", "rev", -2, "To EUR Emergenze", null), t("p2", "rev", 188, "From Conto Deposito", null),
    t("x1", "rev", -4.6, "Caffe", "Bar Roma"), t("x2", "rev", -120, "To Mario Rossi", "Mario Rossi"),
  ], acc);
  assert.deepEqual(await titles(), ["Uscita 4,60 € Bar Roma · Revolut", "Uscita 120,00 € Mario Rossi · Revolut"]);

  // Ricarica Revolut con la carta Fineco: niente notifica né sulla ricarica né sull'addebito Fineco.
  await sync([t("r1", "joint", 500, "Apple Pay Top-Up by *9709", null)]);
  await sync([t("r2", "fin", -500, "Revolut**7181* Dublin IE Carta N. ***** 860", null)]);
  await sync([t("c1", "fin", -150, "Giroconto sul cc n. 1", null), t("c2", "fin", -80, "ESTRATTO CONTO AL 30/10/26 CARTA DI CREDITO DI FINECOBANK", null)]);
  assert.equal((await titles()).length, 2);

  // L'altra metà arriva in una lettura successiva: la notifica della prima metà sparisce.
  await sync([t("b1", "fin", -300, "Bonifico a me stesso", "Io")]);
  assert.equal((await titles()).length, 3);
  await sync([t("b2", "rev", 300, "Bonifico in arrivo", "Io")]);
  assert.deepEqual(await titles(), ["Uscita 4,60 € Bar Roma · Revolut", "Uscita 120,00 € Mario Rossi · Revolut"]);
  // Restano tutti tra i movimenti.
  assert.equal((await as("authenticated", LORIS, "select * from yrols.yrols_transactions")).length, 12);
});

test("carta in attesa: differenza tra saldo disponibile e contabile come movimento HOLD", async () => {
  const { as } = await setup();
  await as("authenticated", LORIS, "select yrols.yrols_claim()");
  const p = { ...payload, balances: [{ accountId: "a1", amount: 1396.05, type: "ITBD", date: today }, { accountId: "a1", amount: 1279.86, type: "ITAV", date: today }] };
  await as("service_role", null, "select yrols.yrols_bank_sync($1)", [p]);
  const rows = await as("authenticated", LORIS, `select id, amount, status, counterparty, "bookingDate"::text d from yrols.yrols_transactions order by status`);
  assert.equal(rows.length, 2);
  const hold = rows.find((r) => r.status === "HOLD");
  assert.equal(hold.id, "attesa-a1");
  assert.equal(Math.round(hold.amount * 100), -11619);
  assert.equal(hold.counterparty, "Pagamenti con carta in attesa");
  assert.equal(hold.d, today);
  assert.equal((await as("authenticated", OTHER, "select * from yrols.yrols_transactions")).length, 0, "solo i membri");
  // Se la banca manda già i propri movimenti in attesa non si aggiunge la riga riassuntiva.
  await as("service_role", null, "select yrols.yrols_bank_sync($1)", [{ ...p, transactions: [{ id: "p1", accountId: "a1", amount: -10, currency: "EUR", bookingDate: today, status: "PDNG" }] }]);
  assert.equal((await as("authenticated", LORIS, "select * from yrols.yrols_transactions where status = 'HOLD'")).length, 0);
  // Spese registrate dalla banca: disponibile = contabile, la riga sparisce.
  await as("service_role", null, "delete from yrols.bank_transactions where id = 'p1'");
  await as("service_role", null, "select yrols.yrols_bank_sync($1)", [{ ...p, balances: [{ accountId: "a1", amount: 1279.86, type: "ITBD", date: today }, { accountId: "a1", amount: 1279.86, type: "ITAV", date: today }] }]);
  assert.equal((await as("authenticated", LORIS, "select * from yrols.yrols_transactions where status = 'HOLD'")).length, 0);
});

test("Scalable: i doppioni nati dal rinnovo si uniscono negli id fissi senza perdere lo storico", async () => {
  const { db } = await setup();
  const f = "20261222070000_yrols_scalable_conti_stabili.sql";
  await db.exec(`
    insert into yrols.bank_connections (id, bank_name, country, status) values ('scalable', 'Scalable Capital', 'DE', 'active') on conflict do nothing;
    insert into yrols.bank_accounts (id, connection_id, bank_name, name, currency, source, updated_at) values
      ('scalable-OLD-titoli', 'scalable', 'Scalable Capital', 'Portafoglio titoli', 'EUR', 'scalable', '2026-12-15'),
      ('scalable-OLD-cash',   'scalable', 'Scalable Capital', 'Liquidità broker',   'EUR', 'scalable', '2026-12-15'),
      ('scalable-NEW-titoli', 'scalable', 'Scalable Capital', 'Portafoglio titoli', 'EUR', 'scalable', '2026-12-22'),
      ('scalable-NEW-cash',   'scalable', 'Scalable Capital', 'Liquidità broker',   'EUR', 'scalable', '2026-12-22'),
      ('scalable-X-titoli',   'scalable', 'Scalable Capital', 'Portafoglio titoli Altro', 'EUR', 'scalable', '2026-12-22');
    insert into yrols.bank_balances (account_id, type, date, amount) values
      ('scalable-OLD-titoli', 'VALU', '2026-12-14', 8780.38), ('scalable-OLD-titoli', 'VALU', '2026-12-15', 8726.62),
      ('scalable-NEW-titoli', 'VALU', '2026-12-15', 8700), ('scalable-NEW-titoli', 'VALU', '2026-12-22', 8583.68),
      ('scalable-OLD-cash', 'ITAV', '2026-12-15', 3.39), ('scalable-NEW-cash', 'ITAV', '2026-12-22', 452.47);
    insert into yrols.investment_holdings (account_id, isin, name, quantity) values
      ('scalable-OLD-titoli', 'IE1', 'Vecchio', 1), ('scalable-NEW-titoli', 'IE2', 'Nuovo', 2);
  `);
  const sql = readFileSync(new URL(f, dir), "utf8");
  await db.exec(sql);
  await db.exec(sql); // rieseguibile
  const rows = async (q) => (await db.query(q)).rows;
  assert.deepEqual((await rows("select id from yrols.bank_accounts where source = 'scalable' order by id")).map((r) => r.id),
    ["scalable-X-titoli", "scalable-portafoglio-cash", "scalable-portafoglio-titoli"]);
  assert.deepEqual((await rows("select date::text d, amount::float a from yrols.bank_balances where account_id = 'scalable-portafoglio-titoli' order by date"))
    .map((r) => [r.d, r.a]), [["2026-12-14", 8780.38], ["2026-12-15", 8700], ["2026-12-22", 8583.68]]);
  assert.equal((await rows("select count(*)::int n from yrols.bank_balances where account_id = 'scalable-portafoglio-cash'"))[0].n, 2);
  assert.deepEqual((await rows("select isin from yrols.investment_holdings order by isin")).map((r) => r.isin), ["IE2"]);
});
