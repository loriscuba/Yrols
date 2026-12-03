/**
 * Controllo settimanale "Risparmio" senza intelligenza artificiale: legge le tabelle pubbliche dei comparatori
 * (Tariffe 24 Ore / SOStariffe) e le pagine dei fornitori, stima la spesa per i consumi di casa e prepara il
 * payload per yrols.yrols_save_offers. Logica pura, senza rete né database: la usa offersCloud.ts e la provano i test.
 *
 * Fonti raggiungibili da GitHub Actions (prova del 3 dic 2026): tariffe.ilsole24ore.com, fastweb.it, beactive.it.
 * Segugio e Amazon rispondono 403 ai server: non si usano e non si aggira il blocco.
 */

export type Category = "luce" | "gas" | "internet" | "telefono";

export const SOURCES = {
  luce: "https://tariffe.ilsole24ore.com/energia-elettrica/",
  gas: "https://tariffe.ilsole24ore.com/gas/",
  internet: "https://tariffe.ilsole24ore.com/internet-casa/",
  telefono: "https://tariffe.ilsole24ore.com/tariffe-cellulari/",
  fastweb: "https://www.fastweb.it/adsl-fibra-ottica/",
  beactive: "https://www.beactive.it/",
} as const;
const SOLE = "Tariffe 24 Ore (SOStariffe)";

/** Offerta come la vuole yrols_save_offers (camelCase). */
export interface OfferOut {
  category: Category; provider: string; name: string; priceType: "fisso" | "variabile" | null;
  monthlyCost: number; regularCost: number | null; promoMonths: number | null;
  currentMonthly: number | null; currentProvider: string | null;
  priceDetails: string | null; conditions: string | null; url: string; source: string; validUntil: null;
}

// ---------- HTML ----------

const ENTITIES: Record<string, string> = { nbsp: " ", euro: "€", amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", agrave: "à", egrave: "è", eacute: "é", igrave: "ì", ograve: "ò", ugrave: "ù" };
export function decode(s: string) {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
/** Testo leggibile di un pezzo di HTML: senza tag, script e spazi doppi; "25 ,95" diventa "25,95". */
export function htmlText(html: string) {
  return decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/[ ‑]/g, (c) => (c === "‑" ? "-" : " ")).replace(/\s+/g, " ").replace(/(\d) ([,.]\d)/g, "$1$2").trim();
}
/** Tutte le tabelle della pagina come righe di celle di testo. */
export function tables(html: string): string[][][] {
  return (html.match(/<table[\s\S]*?<\/table>/gi) ?? []).map((t) =>
    (t.match(/<tr[\s\S]*?<\/tr>/gi) ?? []).map((r) => (r.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) ?? []).map(htmlText)));
}
/** "37,31" / "15.50" / "1.234,5" → numero. */
export function num(s: string | undefined | null): number | null {
  if (!s) return null;
  const m = s.match(/\d[\d.]*(?:,\d+)?|\d+(?:\.\d+)?/);
  if (!m) return null;
  const v = m[0].includes(",") ? Number(m[0].replace(/\./g, "").replace(",", ".")) : Number(m[0]);
  return Number.isFinite(v) ? v : null;
}
const round2 = (n: number) => Math.round(n * 100) / 100;
const eur = (n: number) => n.toFixed(2).replace(".", ",");

// ---------- Luce e gas (Tariffe 24 Ore) ----------

export interface EnergyRow { provider: string; name: string; monthly: number; unitPrice: number; priceType: "fisso" | "variabile" | null }
export interface EnergyPage { rows: EnergyRow[]; baseQty: number | null }

/** "Next Energy 24 Luce di Sorgenia" → nome e fornitore (l'ultimo " di "). */
function splitDi(s: string) {
  const i = s.lastIndexOf(" di ");
  return i > 0 ? { name: s.slice(0, i).trim(), provider: s.slice(i + 4).trim() } : { name: s.trim(), provider: s.trim() };
}

/** Tabelle "Offerta luce/gas | Costo mensile | Prezzo … | Caratteristiche" e consumo su cui è calcolato il costo. */
export function parseSoleEnergy(html: string, kind: "luce" | "gas"): EnergyPage {
  const unit = kind === "luce" ? /kWh/i : /Smc|m³|mc/i;
  const byKey = new Map<string, EnergyRow>();
  for (const t of tables(html)) {
    const head = (t[0] ?? []).join(" ").toLowerCase();
    if (!head.includes("costo mensile") || !(kind === "luce" ? head.includes("luce") || head.includes("energia") : head.includes("gas"))) continue;
    for (const r of t.slice(1)) {
      if (r.length < 3 || !/€/.test(r[1] ?? "") || !unit.test(r[2] ?? "")) continue;
      const monthly = num(r[1]), unitPrice = num(r[2]);
      if (monthly == null || unitPrice == null || monthly <= 0) continue;
      const { name, provider } = splitDi(r[0]);
      const c = (r[3] ?? "").toLowerCase();
      const priceType = /bloccat|fiss/.test(c) ? "fisso" : /indicizz|variabil/.test(c) ? "variabile" : null;
      const key = `${provider}|${name}`.toLowerCase();
      const prev = byKey.get(key);
      byKey.set(key, { provider, name, monthly, unitPrice, priceType: priceType ?? prev?.priceType ?? null });
    }
  }
  const text = htmlText(html);
  const m = kind === "luce" ? text.match(/consumo annuo di ([\d.]+) ?kWh/i) : text.match(/consumo annuo di ([\d.]+) ?(?:m³|m3|mc|Smc)/i);
  return { rows: [...byKey.values()], baseQty: m ? Number(m[1].replace(/\./g, "")) : null };
}

/**
 * Costi in più per ogni kWh/Smc oltre alla materia prima: trasporto, oneri di sistema e accise (stime 2026).
 * Servono solo a spostare il costo mensile del comparatore dai suoi consumi a quelli di casa.
 */
export const ENERGY_EXTRA = { luce: 0.065, gas: 0.3 } as const;
/** IVA: luce domestica 10%; gas 10% fino a 480 Smc l'anno, 22% oltre. */
function energyTaxed(kind: "luce" | "gas", qty: number, perUnit: number) {
  if (kind === "luce") return qty * perUnit * 1.1;
  const low = Math.min(qty, 480), high = Math.max(0, qty - 480);
  return low * perUnit * 1.1 + high * perUnit * 1.22;
}
/** Spesa mensile stimata per `qty` (kWh o Smc l'anno) partendo da quella del comparatore per `baseQty`. */
export function scaleEnergy(kind: "luce" | "gas", row: EnergyRow, baseQty: number, qty: number) {
  const per = row.unitPrice + ENERGY_EXTRA[kind];
  return round2(row.monthly + (energyTaxed(kind, qty, per) - energyTaxed(kind, baseQty, per)) / 12);
}

// ---------- Internet casa (Tariffe 24 Ore) ----------

export interface NetRow { provider: string; name: string; monthly: number; activation: number; mbps: number | null }

/** Tabella "Offerta internet casa | Costo mensile | Voto | Velocità | Costo di attivazione". */
export function parseSoleInternet(html: string): NetRow[] {
  const out: NetRow[] = [];
  for (const t of tables(html)) {
    if (!/internet casa/i.test((t[0] ?? [])[0] ?? "")) continue;
    for (const r of t.slice(1)) {
      if (r.length < 5 || !/€ ?\/ ?mese/.test(r[1])) continue;
      const monthly = num(r[1]);
      if (monthly == null) continue;
      const [provider, ...rest] = r[0].split(" - ");
      const speed = r[3].match(/([\d.,]+) ?(Giga|Gb|Mega|Mb)/i);
      const mbps = speed ? (num(speed[1]) ?? 0) * (/^g/i.test(speed[2]) ? 1000 : 1) : null;
      out.push({ provider: provider.trim(), name: (rest.join(" - ") || provider).trim(), monthly, activation: /inclus|grat/i.test(r[4]) ? 0 : num(r[4]) ?? 0, mbps });
    }
  }
  return out;
}

// ---------- Telefonia mobile (Tariffe 24 Ore) ----------

export interface MobileRow { provider: string; name: string; monthly: number; gb: number; unlimitedCalls: boolean; details: string }

/** Tabella "Offerte … mobile | Costo | Voto | Giga inclusi | Velocità | Chiamate e SMS". */
export function parseSoleMobile(html: string): MobileRow[] {
  const out: MobileRow[] = [];
  for (const t of tables(html)) {
    if (!/mobile/i.test((t[0] ?? [])[0] ?? "")) continue;
    for (const r of t.slice(1)) {
      if (r.length < 6 || !/€ ?\/ ?mese/.test(r[1])) continue;
      const monthly = num(r[1]);
      if (monthly == null) continue;
      const [provider, ...rest] = r[0].split(" - ");
      const gb = /illimitat/i.test(r[3]) ? 9999 : num(r[3]) ?? 0;
      out.push({ provider: provider.trim(), name: (rest.join(" - ") || provider).trim(), monthly, gb, unlimitedCalls: /chiamate illimitate|minuti illimitati/i.test(r[5]), details: `${r[3].replace(/^Internet /i, "")}, ${r[5].replace(/;/g, ",")}` });
    }
  }
  return out;
}

// ---------- Fornitori ----------

/** Fastweb: "Fastweb Casa Start 27,95 € 23,95 €/mese" = prezzo pieno e prezzo per chi ha già Fastweb Mobile. */
export function parseFastweb(html: string): { name: string; full: number; mobile: number }[] {
  const text = htmlText(html);
  const out = new Map<string, { name: string; full: number; mobile: number }>();
  for (const m of text.matchAll(/Fastweb (Casa [A-Z][a-z]+) (\d+,\d\d) ?€ (\d+,\d\d) ?€ ?\/ ?mese/g)) {
    const full = num(m[2])!, mobile = num(m[3])!;
    if (mobile < full && !out.has(m[1])) out.set(m[1], { name: m[1], full, mobile });
  }
  return [...out.values()];
}

/** Beactive: "FiberEvolution Full 15,90 € Per i primi 6 mesi" → mesi di promo per offerta. */
export function parseBeactivePromo(html: string): Map<string, { price: number; months: number }> {
  const text = htmlText(html);
  const out = new Map<string, { price: number; months: number }>();
  for (const m of text.matchAll(/FiberEvolution (\w+) (\d+,\d\d) ?€ Per i primi (\d+) mesi/gi)) {
    const k = `fiberevolution ${m[1].toLowerCase()}`;
    if (!out.has(k)) out.set(k, { price: num(m[2])!, months: Number(m[3]) });
  }
  return out;
}

// ---------- Run ----------

export interface Current { provider: string; monthly: number }
export interface PrevOffer { category: string; provider: string; name: string; monthly_cost: number; regular_cost: number | null; promo_months: number | null; conditions?: string | null }
export interface Profile { kwh_year: number | null; smc_year: number | null; internet_min_mbps: number | null; mobile_gb: number | null }

export interface Pages { luce?: string | null; gas?: string | null; internet?: string | null; telefono?: string | null; fastweb?: string | null; beactive?: string | null }

export interface RunInput {
  pages: Pages; profile: Profile | null;
  current: Partial<Record<Category, Current>>; prev: PrevOffer[];
  /** Quante offerte tenere per voce (più quella del fornitore attuale, se c'è). */
  keep?: number;
}

/** Consumi annui: quelli del profilo, altrimenti stimati dalla spesa (luce 0,30 €/kWh, gas 1,30 €/Smc tutto compreso). */
export function consumption(profile: Profile | null, current: RunInput["current"]) {
  const kwh = profile?.kwh_year ?? (current.luce ? Math.round((current.luce.monthly * 12) / 0.3 / 10) * 10 : 2700);
  const smc = profile?.smc_year ?? (current.gas ? Math.round((current.gas.monthly * 12) / 1.3 / 10) * 10 : 400);
  return { kwh, smc, kwhEstimated: profile?.kwh_year == null, smcEstimated: profile?.smc_year == null };
}

const EXCLUDE = /giovani|under ?\d|business|\bTV\b|partita iva/i;
const sameWord = (a: string, b: string) => a.trim().toLowerCase().split(/[\s.,-]+/)[0] === b.trim().toLowerCase().split(/[\s.,-]+/)[0];

/** Prende le migliori `keep` per prezzo a regime, più quella del fornitore attuale se è nella lista. */
function pick(list: OfferOut[], keep: number, current?: Current) {
  const seen = new Set<string>();
  const sorted = list.filter((o) => { const k = `${o.provider}|${o.name}`.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => (a.regularCost ?? a.monthlyCost) - (b.regularCost ?? b.monthlyCost));
  const top = sorted.slice(0, keep);
  const own = current && sorted.find((o) => sameWord(o.provider, current.provider));
  if (own && !top.includes(own)) top.push(own);
  return top;
}

/**
 * Stesso fornitore scritto in modo diverso dalla settimana prima ("ho." / "ho. Mobile"): tiene il nome già salvato,
 * così l'offerta non risulta nuova. Poi, se la stessa offerta allo stesso prezzo era una promo, ne tiene prezzo a regime e durata.
 */
function carryPromo(o: OfferOut, prev: PrevOffer[]) {
  const known = prev.find((x) => x.category === o.category && x.name.toLowerCase() === o.name.toLowerCase() && sameWord(x.provider, o.provider));
  if (known && known.provider !== o.provider) o = { ...o, provider: known.provider };
  if (o.regularCost != null) return o;
  const p = prev.find((x) => x.category === o.category && x.provider.toLowerCase() === o.provider.toLowerCase() && x.name.toLowerCase() === o.name.toLowerCase());
  if (p && p.regular_cost != null && Math.abs(Number(p.monthly_cost) - o.monthlyCost) < 0.01) {
    return { ...o, regularCost: Number(p.regular_cost), promoMonths: p.promo_months };
  }
  return o;
}

export interface RunResult { sources: string[]; summary: string; offers: OfferOut[]; counts: Record<Category, number> }

export function buildRun(input: RunInput): RunResult {
  const { pages, profile, current, prev } = input;
  const keep = input.keep ?? 5;
  const use = consumption(profile, current);
  const sources: string[] = [];
  const all: Record<Category, OfferOut[]> = { luce: [], gas: [], internet: [], telefono: [] };
  const base = (category: Category) => ({ category, currentMonthly: current[category]?.monthly ?? null, currentProvider: current[category]?.provider ?? null, validUntil: null as null });

  for (const kind of ["luce", "gas"] as const) {
    const html = pages[kind];
    if (!html) continue;
    const page = parseSoleEnergy(html, kind);
    if (!page.rows.length || !page.baseQty) continue;
    sources.push(SOURCES[kind]);
    const qty = kind === "luce" ? use.kwh : use.smc, u = kind === "luce" ? "kWh" : "Smc";
    for (const r of page.rows) {
      all[kind].push({
        ...base(kind), provider: r.provider, name: r.name, priceType: r.priceType,
        monthlyCost: scaleEnergy(kind, r, page.baseQty, qty), regularCost: null, promoMonths: null,
        priceDetails: `${r.unitPrice.toFixed(4).replace(".", ",")} €/${u} materia prima; stima per ${qty} ${u}/anno IVA e oneri inclusi`,
        conditions: r.priceType === "fisso" ? "Prezzo bloccato" : r.priceType === "variabile" ? "Prezzo indicizzato (varia ogni mese)" : null,
        url: SOURCES[kind], source: SOLE,
      });
    }
  }

  if (pages.internet) {
    const promo = pages.beactive ? parseBeactivePromo(pages.beactive) : new Map();
    const rows = parseSoleInternet(pages.internet).filter((r) => !EXCLUDE.test(r.name) && (profile?.internet_min_mbps == null || r.mbps == null || r.mbps >= profile.internet_min_mbps));
    if (rows.length) sources.push(SOURCES.internet);
    for (const r of rows) {
      const cond: string[] = [];
      if (r.activation) cond.push(`attivazione ${eur(r.activation)} € (spalmata su 24 mesi nel costo)`);
      if (/luce|gas|energia/i.test(r.name) || /plenitude|edison|iren|optima/i.test(r.provider)) cond.push("di solito richiede luce e/o gas dello stesso fornitore");
      const bp = /beactive/i.test(r.provider) ? promo.get(r.name.toLowerCase()) : undefined;
      if (bp) cond.push(`prezzo promo per i primi ${bp.months} mesi, dopo non indicato sul sito`);
      all.internet.push({
        ...base("internet"), provider: r.provider, name: r.name, priceType: "fisso",
        monthlyCost: round2(r.monthly + r.activation / 24), regularCost: null, promoMonths: bp ? bp.months : null,
        priceDetails: `${eur(r.monthly)} €/mese${r.mbps ? `, fino a ${r.mbps >= 1000 ? `${r.mbps / 1000} Giga` : `${r.mbps} Mega`}` : ""}`,
        conditions: cond.length ? cond.join("; ") : null, url: SOURCES.internet, source: SOLE,
      });
    }
  }
  if (pages.fastweb) {
    const fw = parseFastweb(pages.fastweb);
    if (fw.length) sources.push(SOURCES.fastweb);
    for (const f of fw) {
      all.internet.push({
        ...base("internet"), provider: "Fastweb", name: `${f.name} (già clienti mobile)`, priceType: "fisso",
        monthlyCost: f.mobile, regularCost: null, promoMonths: null,
        priceDetails: `${eur(f.mobile)} €/mese invece di ${eur(f.full)} €`, conditions: "Prezzo per chi ha già una SIM Fastweb Mobile",
        url: SOURCES.fastweb, source: "Fastweb.it",
      });
    }
  }
  if (pages.beactive && parseBeactivePromo(pages.beactive).size) sources.push(SOURCES.beactive);

  if (pages.telefono) {
    const minGb = profile?.mobile_gb ?? 30;
    const rows = parseSoleMobile(pages.telefono).filter((r) => r.unlimitedCalls && r.gb >= minGb && !EXCLUDE.test(r.name));
    if (rows.length) sources.push(SOURCES.telefono);
    for (const r of rows) {
      all.telefono.push({
        ...base("telefono"), provider: r.provider, name: r.name, priceType: "fisso",
        monthlyCost: r.monthly, regularCost: null, promoMonths: null,
        priceDetails: `${eur(r.monthly)} €/mese, ${r.details}`, conditions: null, url: SOURCES.telefono, source: SOLE,
      });
    }
  }

  const offers: OfferOut[] = [];
  const counts = { luce: 0, gas: 0, internet: 0, telefono: 0 } as Record<Category, number>;
  for (const c of ["luce", "gas", "internet", "telefono"] as const) {
    const chosen = pick(all[c].map((o) => carryPromo(o, prev)), c === "internet" ? keep + 1 : keep, current[c]);
    counts[c] = chosen.length;
    offers.push(...chosen);
  }
  return { sources, summary: summarize(offers, current, use), offers, counts };
}

const LABEL: Record<Category, string> = { luce: "Luce", gas: "Gas", internet: "Internet", telefono: "Mobile" };

/** Riepilogo per Loris: risparmio annuo migliore a regime per voce, prima quelli da almeno 100 € l'anno. */
export function summarize(offers: OfferOut[], current: RunInput["current"], use: ReturnType<typeof consumption>) {
  const parts: { saving: number; text: string }[] = [];
  for (const c of ["luce", "gas", "internet", "telefono"] as const) {
    const list = offers.filter((o) => o.category === c);
    if (!list.length) continue;
    const best = list.reduce((a, b) => ((b.regularCost ?? b.monthlyCost) < (a.regularCost ?? a.monthlyCost) ? b : a));
    const bestPrice = best.regularCost ?? best.monthlyCost;
    const cur = current[c];
    const who = `${best.name}${sameWord(best.name, best.provider) ? "" : ` di ${best.provider}`}`;
    if (!cur) { parts.push({ saving: 0, text: `${LABEL[c]}: la più economica è ${who} a circa ${eur(bestPrice)} €/mese (spesa attuale non nota).` }); continue; }
    const saving = Math.round((cur.monthly - bestPrice) * 12);
    parts.push(saving >= 12
      ? { saving, text: `${LABEL[c]}: con ${who} (${eur(bestPrice)} €/mese${best.regularCost != null ? " a regime" : ""}) risparmi circa ${saving} € l'anno rispetto a ${cur.provider} (${eur(cur.monthly)} €).` }
      : { saving: 0, text: `${LABEL[c]}: ${cur.provider} (${eur(cur.monthly)} €/mese) è già tra le offerte più convenienti.` });
  }
  parts.sort((a, b) => (b.saving >= 100 ? 1 : 0) - (a.saving >= 100 ? 1 : 0) || b.saving - a.saving);
  const notes: string[] = [];
  if (use.kwhEstimated || use.smcEstimated) notes.push(`Consumi stimati (${use.kwh} kWh e ${use.smc} Smc l'anno): inseriscili in I miei consumi per un confronto preciso.`);
  notes.push("Controllo automatico: prezzi dai comparatori, verifica le condizioni sulla pagina prima di cambiare.");
  return [...parts.map((p) => p.text), ...notes].join(" ");
}
