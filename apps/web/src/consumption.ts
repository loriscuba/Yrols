/** Consumi: dettagli dei consumi letti dalle email dei fornitori (tabella yrols.consumption_reports, solo online). */
import { supabase } from "./cloud";
import { consumptionSeries, type ConsumptionSeries, type StoredReport } from "../../server/src/consumption.ts";

export type { ConsumptionSeries, StoredReport };

const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** null se la tabella non c'è ancora (migrazione da applicare) o la versione è quella locale. */
export async function loadConsumption(): Promise<ConsumptionSeries[] | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.from("consumption_reports")
    .select("id,provider,kind,periodFrom:period_from,periodTo:period_to,billTotal:bill_total,deltaAmount:delta_amount,deltaPct:delta_pct,categories,kwh,smc,receivedAt:received_at")
    .order("period_to", { ascending: false, nullsFirst: false }).limit(500);
  if (error) return null;
  const rows: StoredReport[] = (data ?? []).map((r) => ({
    ...r, billTotal: n(r.billTotal), deltaAmount: n(r.deltaAmount), deltaPct: n(r.deltaPct), kwh: n(r.kwh), smc: n(r.smc),
    categories: Array.isArray(r.categories) ? r.categories.map((c: { name: string; amount: unknown }) => ({ name: String(c.name), amount: Number(c.amount) })) : [],
  })) as StoredReport[];
  return consumptionSeries(rows);
}
