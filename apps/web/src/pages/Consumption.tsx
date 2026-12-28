import { useEffect, useState } from "react";
import { ArrowDownRight, ArrowUpRight, Flame, Mail, Zap } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, Empty, Segmented, Stat } from "../components/ui";
import { date, money, moneyShort } from "../format";
import { loadConsumption, type ConsumptionSeries } from "../consumption";

const axis = { stroke: "var(--text-muted)", fontSize: 12, tickLine: false, axisLine: false } as const;
const pct = (v: number) => `${v > 0 ? "+" : ""}${v.toLocaleString("it-IT", { maximumFractionDigits: 1 })}%`;
const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${money(Math.abs(v))}`;
const periodLabel = (from: string | null, to: string | null) => {
  if (from && to && from.slice(0, 7) === to.slice(0, 7)) {
    const s = date(from, { month: "long", year: "numeric" });
    return s[0]!.toUpperCase() + s.slice(1);
  }
  return from && to ? `${date(from, { day: "numeric", month: "short" })} – ${date(to)}` : date(to ?? from);
};
const shortPeriod = (p: string) => date(p, { month: "short", year: "2-digit" });

/** Delta in euro con freccia e testo: più speso = critico, meno = buono (mai solo colore). */
function Delta({ value, pctValue }: { value: number | null; pctValue?: number | null }) {
  if (value === null || value === 0) return <span className="cell-sub">{value === 0 ? "uguale" : "—"}</span>;
  const up = value > 0;
  return (
    <span className={`delta ${up ? "tone-critical" : "tone-good"}`}>
      {up ? <ArrowUpRight size={14} aria-hidden /> : <ArrowDownRight size={14} aria-hidden />}
      {signed(value)}{pctValue !== null && pctValue !== undefined ? ` (${pct(pctValue)})` : ""}
    </span>
  );
}

/**
 * Consumi: dai «dettaglio consumi» che i fornitori mandano per email (Sorgenia: spesa per categoria della
 * bolletta). La lettura email su GitHub Actions li salva; qui si vedono l'ultimo mese, il confronto e l'andamento.
 */
export function ConsumptionPage() {
  const [series, setSeries] = useState<ConsumptionSeries[] | null | undefined>(undefined);
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => { loadConsumption().then(setSeries, () => setSeries(null)); }, []);

  const current = series?.find((s) => s.key === key) ?? series?.[0] ?? null;
  const name = (s: ConsumptionSeries) => `${s.kind === "gas" ? "Gas" : "Luce"}${s.provider ? ` · ${s.provider}` : ""}`;
  const max = Math.max(1, ...(current?.categories ?? []).map((c) => c.amount));
  const top = current?.categories.slice(0, 4).map((c) => c.name) ?? [];

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Consumi</h1>
          <p className="sub">{current ? `${name(current)} · ${periodLabel(current.latest.periodFrom, current.latest.periodTo)}` : "Come consumi luce e gas, dalle email dei fornitori"}</p>
        </div>
        {series && series.length > 1 && (
          <div className="head-actions">
            <Segmented value={current!.key} options={series.map((s) => [s.key, name(s)] as [string, string])} onChange={setKey} />
          </div>
        )}
      </header>

      {series !== undefined && !current && (
        <Card>
          <Empty icon={<Mail />} title="Nessun dettaglio consumi ancora">
            Quando arriva l'email del fornitore con il dettaglio dei consumi (Sorgenia: «Dettaglio dei consumi della tua bolletta»),
            la lettura automatica della posta la mette qui entro un'ora.
          </Empty>
        </Card>
      )}

      {current && (
        <>
          <div className="stats">
            <Stat label="Ultima bolletta" value={money(current.latest.billTotal)} hint={current.provider === "Sorgenia" ? "Escluso canone RAI" : periodLabel(current.latest.periodFrom, current.latest.periodTo)} />
            <Stat label="Rispetto al mese prima" value={<Delta value={current.latest.deltaAmount ?? (current.previous && current.latest.billTotal !== null && current.previous.billTotal !== null ? Math.round((current.latest.billTotal - current.previous.billTotal) * 100) / 100 : null)} />}
              hint={current.latest.deltaPct !== null ? pct(current.latest.deltaPct) : current.previous ? `Prima: ${money(current.previous.billTotal)}` : undefined} />
            {current.categories[0] && (
              <Stat label="Categoria che pesa di più" value={current.categories[0].name}
                hint={`${money(current.categories[0].amount)} · ${Math.round(current.categories[0].share * 100)}% del dettaglio`} />
            )}
            {(current.latest.kwh ?? current.latest.smc) !== null && (
              <Stat label="Consumo" value={current.latest.kwh !== null ? `${current.latest.kwh.toLocaleString("it-IT")} kWh` : `${current.latest.smc!.toLocaleString("it-IT")} Smc`} />
            )}
          </div>

          <div className="grid-2">
            <Card title={<>{current.kind === "gas" ? <Flame size={16} aria-hidden /> : <Zap size={16} aria-hidden />} Spesa per categoria</>}>
              {current.categories.length ? (
                <ul className="hbars consumption-bars">
                  {current.categories.map((c) => (
                    <li key={c.name} title={`${c.name}: ${money(c.amount)}`}>
                      <span className="hbar-label">{c.name}</span>
                      <span className="hbar-track"><span className="hbar-fill" style={{ width: `${(c.amount / max) * 100}%` }} /></span>
                      <span className="hbar-value">{money(c.amount)}{c.delta !== null && c.delta !== 0 && <span className="cell-sub"><Delta value={c.delta} /></span>}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="hint">Questa email non aveva il dettaglio per categoria.</p>}
              {current.previous && current.categories.some((c) => c.delta !== null) && (
                <p className="hint">Sotto ogni importo la differenza con {periodLabel(current.previous.periodFrom, current.previous.periodTo).toLowerCase()}.</p>
              )}
            </Card>
            <Card title="Andamento">
              {current.history.length > 1 ? (
                <ResponsiveContainer width="100%" height={240}>
                  <BarChart data={current.history} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke="var(--grid)" />
                    <XAxis dataKey="period" {...axis} tickFormatter={shortPeriod} />
                    <YAxis {...axis} width={64} tickFormatter={moneyShort} />
                    <Tooltip cursor={{ fill: "var(--hover)" }} labelFormatter={(p) => shortPeriod(String(p))}
                      formatter={(v) => [money(Number(v)), "Bolletta"]}
                      contentStyle={{ background: "var(--surface-raised)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text-primary)", fontSize: 13 }} />
                    <Bar dataKey="total" fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={40} />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <Empty icon={<Zap />} title="Il grafico arriva col prossimo mese">
                  Per ora c'è un solo dettaglio consumi: dal prossimo si vede l'andamento mese per mese.
                </Empty>
              )}
            </Card>
          </div>

          {current.history.length > 1 && top.length > 0 && (
            <Card title="Categorie mese per mese">
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Periodo</th><th className="right">Bolletta</th>{top.map((t) => <th key={t} className="right hide-sm">{t}</th>)}</tr></thead>
                  <tbody>
                    {[...current.history].reverse().map((h) => (
                      <tr key={h.period}>
                        <td>{periodLabel(h.from, h.to)}</td>
                        <td className="right num">{money(h.total)}</td>
                        {top.map((t) => <td key={t} className="right num hide-sm">{h.categories[t] !== undefined ? money(h.categories[t]) : "—"}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
