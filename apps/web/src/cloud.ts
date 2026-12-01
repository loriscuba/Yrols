/**
 * Modalità online: il cruscotto parla direttamente con Supabase invece che con il server locale.
 * Traduce le stesse richieste "/api/..." usate dalle pagine in query Supabase, così le pagine non cambiano.
 * La sicurezza è nel database (RLS): la chiave "anon" pubblicata nella pagina non dà accesso ai dati.
 */
import { createClient } from "@supabase/supabase-js";

const URL_ = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
export const cloudEnabled = !!(URL_ && KEY);
// Chiave di sessione propria: le altre app su loriscuba.github.io usano lo stesso progetto Supabase e la stessa origine,
// quindi con la chiave predefinita ("sb-<progetto>-auth-token") un login o un'uscita da un'altra app cancellava quella di Yrols.
export const AUTH_STORAGE_KEY = "yrols-auth";
export const supabase = cloudEnabled
  ? createClient(URL_!, KEY!, { db: { schema: "yrols" }, auth: { storageKey: AUTH_STORAGE_KEY, persistSession: true, autoRefreshToken: true } })
  : null;

const META = {
  billKinds: ["luce", "gas", "acqua", "internet", "telefono", "rifiuti", "condominio", "affitto", "mutuo", "altro"],
  deadlineCategories: ["casa", "auto", "tasse", "assicurazione", "salute", "documenti", "abbonamenti", "scuola", "altro"],
  recurrences: ["none", "monthly", "bimonthly", "quarterly", "semiannual", "yearly"],
  priorities: ["bassa", "normale", "alta"],
};

type Def = { cols: Record<string, string>; numeric: string[]; order: [string, boolean, boolean?][] };
const TABLES: Record<string, Def> = {
  bills: {
    cols: { provider: "provider", kind: "kind", amount: "amount", dueDate: "due_date", periodFrom: "period_from", periodTo: "period_to", paidAt: "paid_at", notes: "notes",
            invoiceNumber: "invoice_number", issueDate: "issue_date", items: "items", filePath: "file_path", source: "source" },
    numeric: ["amount"],
    order: [["paid_at", true, false], ["due_date", true]],
  },
  deadlines: {
    cols: { title: "title", category: "category", dueDate: "due_date", amount: "amount", recurrence: "recurrence", doneAt: "done_at", notes: "notes" },
    numeric: ["amount"],
    order: [["done_at", true, false], ["due_date", true]],
  },
  suppliers: {
    cols: { key: "key", name: "name", kind: "kind", status: "status", monthly: "monthly", directDebit: "direct_debit", customerCode: "customer_code",
            contractCode: "contract_code", website: "website", phone: "phone", notes: "notes" },
    numeric: ["monthly"],
    order: [["name", true]],
  },
  reminders: {
    cols: { text: "text", remindAt: "remind_at", priority: "priority", doneAt: "done_at" },
    numeric: [],
    order: [["done_at", true, false], ["remind_at", true, true], ["id", false]],
  },
};
const BUCKET = "yrols-fatture";

/** Carica il PDF di una fattura nel bucket privato e restituisce il percorso da salvare sulla bolletta. */
export async function uploadInvoicePdf(file: File): Promise<string> {
  const path = `manuale/${crypto.randomUUID()}.pdf`;
  const r = await supabase!.storage.from(BUCKET).upload(path, file, { contentType: "application/pdf", upsert: false });
  if (r.error) throw new Error(`PDF non caricato: ${r.error.message}`);
  return path;
}

const select = (d: Def) => ["id", ...Object.entries(d.cols).map(([k, c]) => (k === c ? c : `${k}:${c}`)), "createdAt:created_at"].join(",");

function toRow(d: Def, body: Record<string, unknown>) {
  const row: Record<string, unknown> = {};
  for (const [k, c] of Object.entries(d.cols)) {
    if (!(k in body)) continue;
    let v = body[k];
    if (v === "" || v === undefined) v = null;
    if (v !== null && d.numeric.includes(k)) {
      const n = typeof v === "string" ? Number(v.includes(",") ? v.replace(/\./g, "").replace(",", ".") : v) : v;
      if (typeof n !== "number" || !Number.isFinite(n)) throw new Error(`${k === "amount" ? "Importo" : k} non valido`);
      v = n;
    }
    row[c] = v;
  }
  return row;
}

/** Messaggi di errore leggibili per i vincoli del database. */
function friendly(e: { message?: string; code?: string } | null): Error {
  const m = e?.message ?? "Errore sconosciuto";
  if (e?.code === "23502") return new Error("Compila tutti i campi obbligatori");
  if (e?.code === "23505") return new Error("Esiste già un elemento con questo nome");
  if (e?.code === "23514") return new Error("Valore non valido in uno dei campi");
  if (e?.code === "42501" || /permission|row-level/i.test(m)) return new Error("Accesso non autorizzato: rientra con il tuo account");
  return new Error(m);
}
function ok<T>(r: { data: T; error: { message: string; code?: string } | null }): T {
  if (r.error) throw friendly(r.error);
  return r.data;
}
const num = <T extends Record<string, unknown>>(rows: T[], keys: string[]) =>
  rows.map((r) => { const o: Record<string, unknown> = { ...r }; for (const k of keys) if (o[k] !== null && o[k] !== undefined) o[k] = Number(o[k]); return o as T; });

export async function cloudRequest<T>(method: string, fullPath: string, body?: unknown): Promise<T> {
  const sb = supabase!;
  const [path, qs] = fullPath.split("?");
  const q = new URLSearchParams(qs ?? "");
  const parts = path.split("/").filter(Boolean);
  const b = (body ?? {}) as Record<string, unknown>;

  if (path === "/overview") return ok(await sb.rpc("yrols_overview")) as T;
  if (path === "/meta") return META as T;

  if (parts[0] === "bills" && parts[1] === "invoice") return ok(await sb.rpc("yrols_save_invoice", { bill: b })) as T;
  if (parts[0] === "bills" && parts[1] === "file") {
    const r = ok(await sb.storage.from(BUCKET).createSignedUrl(String(q.get("path")), 300));
    return { url: r?.signedUrl } as T;
  }
  if (parts[0] === "bills" && method === "DELETE") {
    // Elimina anche il PDF della fattura, se c'è.
    const r = ok(await sb.from("bills").select("file_path").eq("id", Number(parts[1])).maybeSingle()) as { file_path: string | null } | null;
    if (r?.file_path) await sb.storage.from(BUCKET).remove([r.file_path]);
  }

  const def = TABLES[parts[0]];
  if (def) {
    const sel = select(def);
    const id = parts[1] ? Number(parts[1]) : null;
    if (method === "GET") {
      let query = sb.from(parts[0]).select(sel);
      for (const [col, asc, nullsFirst] of def.order) query = query.order(col, { ascending: asc, nullsFirst });
      return num(ok(await query) as unknown as Record<string, unknown>[], def.numeric) as T;
    }
    if (method === "POST") return ok(await sb.from(parts[0]).insert(toRow(def, b)).select(sel).single()) as T;
    if (method === "PATCH") return ok(await sb.from(parts[0]).update(toRow(def, b)).eq("id", id).select(sel).single()) as T;
    if (method === "DELETE") { ok(await sb.from(parts[0]).delete().eq("id", id)); return undefined as T; }
  }

  if (parts[0] === "banks") {
    if (parts[1] === "accounts") return ok(await sb.from("yrols_accounts").select("*").order("bankName").order("name")) as T;
    if (parts[1] === "connections")
      return ok(await sb.from("bank_connections").select("id,bankName:bank_name,country,validUntil:valid_until,status").order("valid_until")) as T;
    if (parts[1] === "history") return ok(await sb.rpc("yrols_history", { days: Number(q.get("days")) || 180 })) as T;
    if (parts[1] === "last-sync") {
      const r = ok(await sb.from("bank_syncs").select("source,syncedAt:synced_at,receivedAt:received_at,summary")
        .neq("source", "email").order("id", { ascending: false }).limit(1));
      return (r?.[0] ?? null) as T;
    }
    if (parts[1] === "transactions") {
      let query = sb.from("yrols_transactions").select("*");
      if (q.get("accountId")) query = query.eq("accountId", q.get("accountId")!);
      if (q.get("from")) query = query.gte("bookingDate", q.get("from")!);
      if (q.get("to")) query = query.lte("bookingDate", q.get("to")!);
      const text = q.get("q")?.replace(/[,()*%]/g, " ").trim();
      if (text) query = query.or(`description.ilike.*${text}*,counterparty.ilike.*${text}*`);
      // Le banche danno solo la data, non l'ora: a parità di giorno prima i movimenti in attesa (i più recenti).
      // HOLD = spese con carta autorizzate ma non ancora registrate (Fineco), PDNG = in attesa mandati dalla banca.
      return ok(await query.order("bookingDate", { ascending: false }).order("status", { ascending: false })
        .order("valueDate", { ascending: false, nullsFirst: true }).limit(Math.min(Number(q.get("limit")) || 200, 2000))) as T;
    }
  }

  if (parts[0] === "email") {
    if (parts[1] === "status") {
      type St = { account: { email: string; status: string; provider: string } | null; lastScan: unknown } | null;
      const res = await sb.rpc("yrols_email_status");
      // Se la migrazione Gmail non è ancora applicata, ripiega sull'ultima lettura registrata.
      const r: St = res.error
        ? { account: null, lastScan: ok(await sb.from("bank_syncs").select("at:received_at,summary").eq("source", "email").order("id", { ascending: false }).limit(1))?.[0] ?? null }
        : res.data as St;
      const acc = r?.account ?? null;
      return { configured: !!acc || !!r?.lastScan, cloud: true, user: acc?.email ?? null, host: null, provider: acc?.provider ?? null,
        accountStatus: acc?.status ?? null, lastScan: r?.lastScan ?? null } as T;
    }
    if (parts[1] === "scan") throw new Error("Online la posta viene letta in automatico ogni ora da GitHub");
    if (parts[1] === "suggestions" && !parts[2]) {
      const r = ok(await sb.from("email_suggestions")
        .select("id,sender,subject,receivedAt:received_at,kind,provider,billKind:bill_kind,title,amount,dueDate:due_date,snippet,status,createdId:created_id,invoiceNumber:invoice_number,filePath:file_path")
        .eq("status", q.get("status") ?? "pending").order("due_date", { ascending: false, nullsFirst: false }));
      return num(r as Record<string, unknown>[], ["amount"]) as T;
    }
    if (parts[3] === "accept") return ok(await sb.rpc("yrols_accept_suggestion", { suggestion_id: Number(parts[2]), overrides: b })) as T;
    if (parts[3] === "dismiss") { ok(await sb.from("email_suggestions").update({ status: "dismissed" }).eq("id", Number(parts[2]))); return undefined as T; }
  }

  if (parts[0] === "savings") {
    if (method === "GET" && !parts[1]) {
      const [offers, runs, profile, suppliers, bills] = await Promise.all([
        sb.from("saving_offers").select("id,category,provider,name,priceType:price_type,monthlyCost:monthly_cost,currentMonthly:current_monthly,currentProvider:current_provider,priceDetails:price_details,conditions,url,source,validUntil:valid_until,status,active,firstSeen:first_seen,lastSeen:last_seen,regularCost:regular_cost,promoMonths:promo_months")
          .order("monthly_cost"),
        sb.from("saving_runs").select("runAt:run_at,sources,summary,offersCount:offers_count").order("id", { ascending: false }).limit(1),
        sb.from("saving_profile").select("kwhYear:kwh_year,smcYear:smc_year,powerKw:power_kw,resident,province,internetMinMbps:internet_min_mbps,mobileLines:mobile_lines,mobileGb:mobile_gb,notes,updatedAt:updated_at").maybeSingle(),
        // Anagrafica fornitori: se la tabella non c'è ancora si ripiega sui pagamenti ricorrenti.
        sb.from("suppliers").select("name,kind,monthly,status"),
        // Ultime bollette con le voci: servono a scorporare i conti con più servizi (es. Fastweb casa + mobile).
        sb.from("bills").select("provider,kind,dueDate:due_date,items").not("items", "is", null).order("due_date", { ascending: false }).limit(60),
      ]);
      return {
        offers: num(ok(offers) as Record<string, unknown>[], ["monthlyCost", "currentMonthly", "regularCost"]),
        lastRun: (ok(runs) as unknown[])[0] ?? null,
        profile: num([ok(profile) as Record<string, unknown> ?? {}], ["kwhYear", "smcYear", "powerKw"])[0],
        suppliers: suppliers.error ? null : num(suppliers.data as Record<string, unknown>[], ["monthly"]),
        bills: bills.error ? [] : bills.data,
      } as T;
    }
    if (method === "PATCH" && parts[1] === "offers") {
      ok(await sb.from("saving_offers").update({ status: b.status }).eq("id", Number(parts[2])));
      return undefined as T;
    }
    if (method === "PATCH" && parts[1] === "profile") {
      const map: Record<string, string> = { kwhYear: "kwh_year", smcYear: "smc_year", powerKw: "power_kw", resident: "resident", province: "province",
        internetMinMbps: "internet_min_mbps", mobileLines: "mobile_lines", mobileGb: "mobile_gb", notes: "notes" };
      const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
      for (const [k, c] of Object.entries(map)) if (k in b) row[c] = b[k] === "" ? null : b[k];
      ok(await sb.from("saving_profile").update(row).eq("id", 1));
      return undefined as T;
    }
  }

  throw new Error(`Richiesta non supportata online: ${method} ${path}`);
}
