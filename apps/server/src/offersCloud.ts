/**
 * Controllo settimanale "Risparmio" su GitHub Actions, senza Claude: scarica le pagine pubbliche dei comparatori,
 * calcola le offerte (offersCheck.ts) e le salva con yrols.yrols_save_offers, che aggiorna anche "Ultimo controllo".
 * Le voci di cui non si legge nessuna offerta restano come erano. Nei log solo conteggi (repo e log pubblici).
 *
 * DRY_RUN=1: non scrive nel database (e senza Supabase usa una spesa attuale vuota); stampa le offerte trovate.
 */
import { buildRun, SOURCES, type Category, type Current, type Pages, type PrevOffer, type Profile } from "./offersCheck.ts";

const dry = process.env.DRY_RUN === "1";
const url = process.env.SUPABASE_URL?.replace(/\/+$/, "");
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if ((!url || !key) && !dry) { console.log("Supabase non configurato: niente da fare."); process.exit(0); }

const headers = { apikey: key ?? "", Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Accept-Profile": "yrols", "Content-Profile": "yrols" };
async function rest(path: string, init: RequestInit = {}) {
  const res = await fetch(`${url}/rest/v1/${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  if (!res.ok) throw new Error(`Supabase ${res.status} su ${path.split("?")[0]}`);
  return res.json();
}

async function page(u: string): Promise<string | null> {
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetch(u, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "Accept-Language": "it-IT,it;q=0.9", Accept: "text/html" },
        signal: AbortSignal.timeout(40_000),
      });
      if (res.ok) return await res.text();
      console.log(`${new URL(u).hostname}: HTTP ${res.status}`);
    } catch (e) { console.log(`${new URL(u).hostname}: ${(e as Error).name}`); }
  }
  return null;
}

const names = Object.keys(SOURCES) as (keyof typeof SOURCES)[];
const pages = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await page(SOURCES[n])]))) as Pages;

let profile: Profile | null = null, prev: PrevOffer[] = [];
const current: Partial<Record<Category, Current>> = {};
if (url && key) {
  profile = ((await rest("saving_profile?select=kwh_year,smc_year,internet_min_mbps,mobile_gb&id=eq.1")) as Profile[])[0] ?? null;
  prev = (await rest("saving_offers?select=category,provider,name,monthly_cost,regular_cost,promo_months,current_monthly,current_provider,last_seen&order=last_seen.desc&limit=500")) as
    (PrevOffer & { current_monthly: number | null; current_provider: string | null })[];
  // Spesa attuale: quella con cui ha confrontato l'ultimo controllo (sa separare luce e gas, e il mobile Fastweb),
  // altrimenti l'anagrafica fornitori.
  for (const p of prev as (PrevOffer & { current_monthly: number | null; current_provider: string | null })[]) {
    const c = p.category as Category;
    if (!(c in current) && p.current_monthly != null && p.current_provider) current[c] = { provider: p.current_provider, monthly: Number(p.current_monthly) };
  }
  const suppliers = (await rest("suppliers?select=name,kind,monthly,status").catch(() => [])) as { name: string; kind: string; monthly: number | null; status: string | null }[];
  for (const s of suppliers) {
    const c = s.kind as Category;
    if (["luce", "gas", "internet", "telefono"].includes(c) && !(c in current) && s.monthly != null && s.status !== "nascosto") current[c] = { provider: s.name, monthly: Number(s.monthly) };
  }
}

const run = buildRun({ pages, profile, current, prev });
const fetched = names.filter((n) => pages[n]).length;
console.log(`Pagine lette ${fetched}/${names.length}; offerte: luce ${run.counts.luce}, gas ${run.counts.gas}, internet ${run.counts.internet}, mobile ${run.counts.telefono}`);
if (dry) {
  if (!(url && key)) for (const o of run.offers) console.log(`${o.category} | ${o.provider} | ${o.name} | ${o.monthlyCost}${o.regularCost != null ? ` → ${o.regularCost}` : ""} | ${o.priceDetails ?? ""} | ${o.conditions ?? ""}`);
  if (!(url && key)) console.log(`Riepilogo: ${run.summary}`);
  process.exit(run.offers.length ? 0 : 1);
}
if (!run.offers.length) {
  console.log("::error::Nessuna offerta letta: le pagine dei comparatori sono cambiate o non rispondono. Niente salvato.");
  process.exit(1);
}
const r = await rest("rpc/yrols_save_offers", { method: "POST", body: JSON.stringify({ run: { sources: run.sources, summary: run.summary, offers: run.offers } }) });
console.log(`Controllo salvato: ${r.offers} offerte`);
const missing = (["luce", "gas", "internet", "telefono"] as const).filter((c) => !run.counts[c]);
if (missing.length) console.log(`::warning::Nessuna offerta per: ${missing.join(", ")} (restano quelle della settimana prima)`);
