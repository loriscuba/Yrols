import { test } from "node:test";
import assert from "node:assert/strict";
import { isConsumptionEmail, parseConsumption } from "../src/consumption.ts";
import { htmlToText } from "../src/emailParser.ts";

// Dati inventati, con la stessa forma delle email "dettaglio consumi" di Sorgenia.
const html = `<html><head><style>td{color:red}</style></head><body><table>
<tr><td>La tua energia, ancora più sotto controllo</td><td>01/10/2026 - 31/10/2026</td></tr>
<tr><td><h1>Ecco come hai consumato secondo l&#39;ultima bolletta</h1></td></tr>
<tr><td>La tua ultima bolletta</td></tr>
<tr><td>Totale Bolletta,<br>escluso canone RAI</td></tr>
<tr><td>&euro;61,40</td><td><img alt="">&euro;12</td></tr>
<tr><td>+24% vs mese precedente</td></tr>
<tr><td><h2>Dettaglio consumi per categoria</h2></td></tr>
<tr><td>Riscaldamento</td><td>&euro;15</td></tr>
<tr><td>Frigoriferi, Freezer</td><td>&euro;9</td></tr>
<tr><td>Lavanderia</td><td>&euro;7</td></tr>
<tr><td>Always On</td><td>&euro;6</td></tr>
<tr><td>Intrattenimento</td><td>&euro;5</td></tr>
<tr><td>Cucina</td><td>&euro;4,50</td></tr>
<tr><td>Scopri come risparmiare</td></tr>
<tr><td>Hai consumato 182 kWh</td></tr>
</table></body></html>`;

const email = { from: "Sorgenia Beyond <noreply@sorgenia.it>", subject: "Dettaglio dei consumi della tua bolletta di €61,40", text: htmlToText(html) };

test("email dettaglio consumi Sorgenia: periodo, totale, differenza e categorie", () => {
  assert.equal(isConsumptionEmail(email), true);
  const r = parseConsumption(email);
  assert.ok(r);
  assert.deepEqual([r.provider, r.kind, r.periodFrom, r.periodTo, r.billTotal, r.deltaAmount, r.deltaPct, r.kwh],
    ["Sorgenia", "luce", "2026-10-01", "2026-10-31", 61.4, 12, 24, 182]);
  assert.deepEqual(r.categories, [
    { name: "Riscaldamento", amount: 15 }, { name: "Frigoriferi, Freezer", amount: 9 }, { name: "Lavanderia", amount: 7 },
    { name: "Always On", amount: 6 }, { name: "Intrattenimento", amount: 5 }, { name: "Cucina", amount: 4.5 },
  ]);
});

test("categorie su una riga sola e consumo in calo", () => {
  const r = parseConsumption({
    from: "Sorgenia <info@sorgenia.it>", subject: "Dettaglio dei consumi della tua bolletta di €40,00",
    text: "01/02/2027 - 28/02/2027\nTotale Bolletta, escluso canone RAI €40,00\n↓ €8\n-17% vs mese precedente\nDettaglio consumi per categoria\nRiscaldamento €10\nLavanderia €6\n",
  });
  assert.ok(r);
  assert.deepEqual([r.billTotal, r.deltaAmount, r.deltaPct], [40, -8, -17]);
  assert.deepEqual(r.categories.map((c) => c.name), ["Riscaldamento", "Lavanderia"]);
});

test("la bolletta vera e le email di altri fornitori non sono dettaglio consumi", () => {
  assert.equal(isConsumptionEmail({ from: "Sorgenia <noreply@sorgenia.it>", subject: "La tua bolletta è disponibile", text: "Importo da pagare € 72,70 entro il 15/12/2026" }), false);
  assert.equal(isConsumptionEmail({ from: "Fastweb <noreply@fastweb.it>", subject: "Dettaglio consumi della tua SIM", text: "Hai usato 3 GB" }), false);
  assert.equal(parseConsumption({ from: "Sorgenia <noreply@sorgenia.it>", subject: "Il tuo conto", text: "Ciao" }), null);
});

test("riepilogo: un periodo ripetuto conta una volta, confronto categorie col mese prima", async () => {
  const { consumptionSeries } = await import("../src/consumption.ts");
  const base = { provider: "Sorgenia", kind: "luce" as const, deltaAmount: null, deltaPct: null, kwh: null, smc: null };
  const s = consumptionSeries([
    { ...base, id: 1, receivedAt: "2026-11-05T10:00:00Z", periodFrom: "2026-10-01", periodTo: "2026-10-31", billTotal: 50, categories: [{ name: "Riscaldamento", amount: 8 }, { name: "Lavanderia", amount: 8 }] },
    { ...base, id: 2, receivedAt: "2026-12-05T10:00:00Z", periodFrom: "2026-11-01", periodTo: "2026-11-30", billTotal: 70, categories: [{ name: "Lavanderia", amount: 6 }, { name: "Riscaldamento", amount: 18 }, { name: "Cucina", amount: 6 }] },
    { ...base, id: 3, receivedAt: "2026-12-06T10:00:00Z", periodFrom: "2026-11-01", periodTo: "2026-11-30", billTotal: 72.7, categories: [{ name: "Lavanderia", amount: 6 }, { name: "Riscaldamento", amount: 18 }, { name: "Cucina", amount: 6 }] },
  ]);
  assert.equal(s.length, 1);
  const x = s[0]!;
  assert.deepEqual([x.latest.id, x.previous?.id, x.history.map((h) => h.total)], [3, 1, [50, 72.7]]);
  assert.deepEqual(x.categories.map((c) => [c.name, c.share, c.delta]), [["Riscaldamento", 0.6, 10], ["Lavanderia", 0.2, -2], ["Cucina", 0.2, null]]);
});

test("testo HTML pieno di spazi e &zwnj; (forma reale Sorgenia): differenza in euro letta", () => {
  const pad = "\n" + " ".repeat(120) + "\n" + " ".repeat(80) + "\n";
  const text = ["Scopri quale categorie di consumo impattano " + "&zwnj; ".repeat(300), "La tua energia, ancora più sotto controllo", "01/09/2026 - 30/09/2026",
    "La tua ultima bolletta", "Totale Bolletta,", "escluso canone RAI", "€50,10", "€9", "+22% vs mese precedente", "Dettaglio consumi per categoria",
    "Riscaldamento", "€11", "Altro", "€2", "Totale spesa per la quota consumi", "€13", "Consigli su misura per te"].join(pad);
  const r = parseConsumption({ from: "Sorgenia Beyond <noreply@sorgenia.it>", subject: "Dettaglio dei consumi della tua bolletta di €50,10", text });
  assert.ok(r);
  assert.deepEqual([r.periodFrom, r.billTotal, r.deltaAmount, r.deltaPct], ["2026-09-01", 50.1, 9, 22]);
  assert.deepEqual(r.categories, [{ name: "Riscaldamento", amount: 11 }, { name: "Altro", amount: 2 }]);
});
