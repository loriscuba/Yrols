/**
 * Email con il dettaglio dei consumi (es. Sorgenia "Ecco come hai consumato secondo l'ultima bolletta"):
 * periodo, totale della bolletta, differenza col mese prima e spesa per categoria (Riscaldamento, Frigoriferi…).
 * Non sono bollette da pagare: finiscono nella pagina Consumi, non tra le proposte di "Da email".
 * Funzione pura: nessun accesso alla rete, facile da testare.
 */
import { PROVIDERS, parseItalianAmount, type ParsedEmail } from "./emailParser.ts";

export interface ConsumptionCategory { name: string; amount: number }
export interface ConsumptionReport {
  provider: string | null;
  kind: "luce" | "gas";
  periodFrom: string | null;
  periodTo: string | null;
  /** Totale della bolletta a cui si riferisce il dettaglio (Sorgenia: escluso canone RAI). */
  billTotal: number | null;
  /** Differenza in euro rispetto al mese precedente: positiva = si è speso di più. */
  deltaAmount: number | null;
  deltaPct: number | null;
  categories: ConsumptionCategory[];
  kwh: number | null;
  smc: number | null;
}

// Oggetto o testo tipici delle email di dettaglio consumi (non della bolletta vera, che ha "è disponibile", "emessa"…).
const CONSUMPTION = /dettaglio (?:dei )?consumi|come hai consumato|report (?:dei |dei tuoi )?consumi|analisi (?:dei )?(?:tuoi )?consumi|i tuoi consumi (?:del|di) /i;
const CATEGORY_HEAD = /dettaglio (?:dei )?consumi per categoria|consumi per categoria|ripartizione (?:dei )?consumi/i;
const EURO_ONLY = /^(?:€\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)|(\d+(?:[.,]\d{1,2})?)\s*(?:€|euro))$/i;
const NAME_EURO = /^([A-Za-zÀ-ÿ][\wÀ-ÿ'’,&/().\- ]{1,48}?)\s*[:.\-–]*\s*(?:€\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)|(\d+(?:[.,]\d{1,2})?)\s*(?:€|euro))$/i;
const NOT_CATEGORY = /^(?:totale|importo|bolletta|la tua|tua |ecco|vs |rispetto|mese|periodo|scopri|vai |accedi|scarica)/i;

const iso = (d: string, m: string, y: string) => {
  const yy = +y < 100 ? 2000 + +y : +y;
  const dt = new Date(Date.UTC(yy, +m - 1, +d));
  return dt.getUTCMonth() === +m - 1 && dt.getUTCDate() === +d ? dt.toISOString().slice(0, 10) : null;
};
const num = (s: string) => {
  const t = s.replace(/\s/g, "");
  const n = /,\d+$/.test(t) ? Number(t.replace(/\./g, "").replace(",", ".")) : Number(t.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};

/** È un'email di dettaglio consumi di un fornitore di luce o gas? */
export function isConsumptionEmail(e: Pick<ParsedEmail, "from" | "subject" | "text">): boolean {
  const head = `${e.subject}\n${e.from}`;
  const known = PROVIDERS.find(([re]) => re.test(head));
  if (known && known[2] !== "luce" && known[2] !== "gas") return false;
  if (CONSUMPTION.test(e.subject)) return true;
  // Nel solo testo serve anche il blocco delle categorie, e un fornitore di energia noto.
  return !!known && CONSUMPTION.test(e.text) && CATEGORY_HEAD.test(e.text);
}

/** Testo compatto: le email HTML dei fornitori sono piene di spazi e di "&zwnj;" (fino a migliaia di caratteri vuoti). */
export function compactText(text: string): string {
  return text.replace(/&zwnj;|&#8204;|[\u200b-\u200d\ufeff]/g, "").replace(/\u00a0/g, " ")
    .split(/\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
}
const lines = (text: string) => compactText(text).split("\n");

/** Righe "Categoria €N" (anche su due righe: nome, poi importo) dopo il titolo "Dettaglio consumi per categoria". */
function categories(ls: string[]): ConsumptionCategory[] {
  const start = ls.findIndex((l) => CATEGORY_HEAD.test(l));
  if (start < 0) return [];
  const out: ConsumptionCategory[] = [];
  let misses = 0;
  for (let i = start + 1; i < ls.length && misses < 3; i++) {
    const l = ls[i]!;
    const same = l.match(NAME_EURO);
    if (same && !NOT_CATEGORY.test(same[1]!)) {
      const v = parseItalianAmount(same[2] ?? same[3]!);
      if (v !== null) { out.push({ name: same[1]!.replace(/[\s:.\-–]+$/, ""), amount: v }); misses = 0; continue; }
    }
    const next = ls[i + 1]?.match(EURO_ONLY);
    if (next && /^[A-Za-zÀ-ÿ]/.test(l) && l.length <= 50 && !NOT_CATEGORY.test(l) && !/€/.test(l)) {
      const v = parseItalianAmount(next[1] ?? next[2]!);
      if (v !== null) { out.push({ name: l, amount: v }); i++; misses = 0; continue; }
    }
    if (out.length) misses++; // dopo la prima categoria si tollerano poche righe estranee (separatori, icone)
    else if (i - start > 6) break;
  }
  // La stessa categoria ripetuta (versione testo + HTML) si conta una volta.
  const seen = new Set<string>();
  return out.filter((c) => { const k = c.name.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

export function parseConsumption(e: ParsedEmail): ConsumptionReport | null {
  if (!isConsumptionEmail(e)) return null;
  const all = `${e.subject}\n${compactText(e.text)}`;
  const ls = lines(e.text);
  const known = PROVIDERS.find(([re]) => re.test(`${e.subject}\n${e.from}`)) ?? PROVIDERS.find(([re]) => re.test(all));

  const period = all.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s*[-–—]\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})/)
    ?? all.match(/dal\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s+al\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i);
  const periodFrom = period ? iso(period[1]!, period[2]!, period[3]!) : null;
  const periodTo = period ? iso(period[4]!, period[5]!, period[6]!) : null;

  const totalM = all.match(/totale\s+bolletta[^€\d]{0,60}€\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i)
    ?? all.match(/bolletta di\s*€\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i);
  const billTotal = totalM ? parseItalianAmount(totalM[1]!) : null;

  // "↑ €21" e "+40% vs mese precedente": il segno della percentuale (o la freccia) dice se è salito o sceso.
  const pctM = all.match(/([+\-−–]?\s*\d+(?:[.,]\d+)?)\s*%\s*(?:vs|rispetto al?)\s*(?:il\s+)?mese precedente/i);
  let deltaPct = pctM ? num(pctM[1]!.replace(/[−–]/, "-")) : null;
  const before = pctM ? all.slice(Math.max(0, pctM.index! - 80), pctM.index!) : "";
  const deltaM = before.match(/([↑↓▲▼+\-−]?)\s*€\s*(\d+(?:[.,]\d{1,2})?)\s*$/);
  let deltaAmount = deltaM ? parseItalianAmount(deltaM[2]!) : null;
  const down = /[↓▼\-−]/.test(deltaM?.[1] ?? "") || (deltaPct !== null && deltaPct < 0) || /in calo|in meno|risparmiat/i.test(before);
  if (deltaAmount !== null && down) deltaAmount = -deltaAmount;
  if (deltaPct !== null && down && deltaPct > 0) deltaPct = -deltaPct;

  const kwhM = all.match(/(\d{1,3}(?:\.\d{3})*(?:,\d+)?|\d+(?:[.,]\d+)?)\s*kwh\b/i);
  const smcM = all.match(/(\d{1,3}(?:\.\d{3})*(?:,\d+)?|\d+(?:[.,]\d+)?)\s*(?:smc|sm3|m3|mc)\b/i);
  const gas = /\bgas\b/i.test(e.subject) || (!kwhM && !!smcM) || known?.[2] === "gas" && !/luce|energia elettrica|kwh/i.test(all);

  const cats = categories(ls);
  if (billTotal === null && !cats.length && deltaAmount === null) return null;
  return {
    provider: known?.[1] ?? null,
    kind: gas ? "gas" : "luce",
    periodFrom, periodTo, billTotal, deltaAmount, deltaPct,
    categories: cats,
    kwh: kwhM ? num(kwhM[1]!) : null,
    smc: smcM ? num(smcM[1]!) : null,
  };
}

// ——— Riepilogo per la pagina Consumi ———

export interface StoredReport extends ConsumptionReport { id: number; receivedAt: string | null }
export interface CategoryRow { name: string; amount: number; share: number; previous: number | null; delta: number | null }
export interface ConsumptionSeries {
  key: string; provider: string | null; kind: "luce" | "gas";
  latest: StoredReport; previous: StoredReport | null;
  categories: CategoryRow[];
  /** Un punto per periodo, dal più vecchio: totale bolletta e spesa per categoria. */
  history: { period: string; from: string | null; to: string | null; total: number | null; categories: Record<string, number> }[];
  reports: StoredReport[];
}

const periodKey = (r: StoredReport) => r.periodTo ?? r.receivedAt?.slice(0, 10) ?? "";

/** Raggruppa per fornitore e tipo; per ogni periodo tiene l'email più recente (le ripetizioni non contano doppio). */
export function consumptionSeries(reports: StoredReport[]): ConsumptionSeries[] {
  const groups = new Map<string, Map<string, StoredReport>>();
  for (const r of reports) {
    const key = `${r.provider ?? "Fornitore"}|${r.kind}`;
    const byPeriod = groups.get(key) ?? new Map<string, StoredReport>();
    const p = periodKey(r);
    const old = byPeriod.get(p);
    if (!old || (r.receivedAt ?? "") > (old.receivedAt ?? "")) byPeriod.set(p, r);
    groups.set(key, byPeriod);
  }
  const out: ConsumptionSeries[] = [];
  for (const [key, byPeriod] of groups) {
    const list = [...byPeriod.values()].sort((a, b) => periodKey(b).localeCompare(periodKey(a)));
    const latest = list[0]!, previous = list[1] ?? null;
    const sum = latest.categories.reduce((s, c) => s + c.amount, 0);
    const prev = new Map((previous?.categories ?? []).map((c) => [c.name.toLowerCase(), c.amount]));
    const categories = [...latest.categories].sort((a, b) => b.amount - a.amount).map((c) => {
      const p = previous ? prev.get(c.name.toLowerCase()) ?? null : null;
      return { name: c.name, amount: c.amount, share: sum ? c.amount / sum : 0, previous: p, delta: p === null ? null : Math.round((c.amount - p) * 100) / 100 };
    });
    const history = [...list].reverse().map((r) => ({
      period: periodKey(r), from: r.periodFrom, to: r.periodTo, total: r.billTotal,
      categories: Object.fromEntries(r.categories.map((c) => [c.name, c.amount])),
    }));
    out.push({ key, provider: latest.provider, kind: latest.kind, latest, previous, categories, history, reports: list });
  }
  // Prima la luce, poi il gas; a parità il periodo più recente.
  return out.sort((a, b) => a.kind.localeCompare(b.kind) * -1 || periodKey(b.latest).localeCompare(periodKey(a.latest)));
}
