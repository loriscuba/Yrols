import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildRun, consumption, num, parseBeactivePromo, parseFastweb, parseSoleEnergy, parseSoleInternet, parseSoleMobile, scaleEnergy,
} from "../src/offersCheck.ts";

// Pezzi ridotti delle pagine reali (struttura del 3 dic 2026).
const td = (s: string) => `<td class="text-sm p-3"> ${s} </td>`;
const table = (rows: string[][]) => `<table><tbody>${rows.map((r) => `<tr>${r.map(td).join("")}</tr>`).join("")}</tbody></table>`;

const LUCE = `<h2>Qual è il fornitore</h2>${table([
  ["Offerta luce", "Costo mensile", "Prezzo energia elettrica"],
  ["Next Energy Puntuale Luce di Sorgenia", "37,31 € / mese", "0,2026 € / kWh"],
  ["Energia Lunga Luce Easy di Illumia", "37,50 € / mese", "0,1650 € / kWh"],
  ["Fixa Time 24 Click Luce di Plenitude", "42,39 € / mese", "0,1411 € / kWh"],
])}<p>La spesa mensile è stimata sulla base delle condizioni economiche del fornitore di energia elettrica indicato e calcolata per una potenza impegnata di 3 KW e un consumo annuo di 1492 kWh, a uso domestico.</p>
${table([
  ["Offerta luce", "Costo mensile", "Prezzo energia elettrica", "Caratteristiche Tariffa"],
  ["Energia Lunga Luce Easy di Illumia", "37,50 € / mese", "0,1650 € / kWh", "Prezzo bloccato"],
])}${table([
  ["Offerta luce", "Costo mensile", "Prezzo energia elettrica", "Caratteristiche Tariffa"],
  ["Next Energy Puntuale Luce di Sorgenia", "37,31 € / mese", "0,2026 € / kWh", "Indicizzata non ARERA"],
])}`;

const GAS = `${table([
  ["Offerta gas", "Costo mensile", "Prezzo gas metano"],
  ["Dynamic Gas di Edison Energia", "17,22 € / mese", "0,8320 € / Smc"],
  ["Fisso Gas 36 Web di Dolomiti Energia", "20,13 € / mese", "0,7230 € / Smc"],
])}<p>La spesa mensile è stimata sulla base delle condizioni economiche del fornitore di gas indicato e calcolata per un consumo annuo di 180m³</p>`;

const NET = table([
  ["Offerta internet casa", 'Costo mensile', 'Voto SOSradar identificate dal nostro team." data-color="kart">', "Velocità", "Costo di attivazione"],
  ["Beactive - FiberEvolution Full", "15.50 € / mese", "3.85", "1 Giga", "29.50€"],
  ["Iren Fibra - Iren Stay Connettività Fibra Internet Casa", "18.99 € / mese", "3.40", "1 Giga", "Incluso"],
  ["TIM casa - WiFi Special Carta Giovani", "21.90 € / mese", "3.30", "2.5 Giga", "39.90€"],
  ["Sky WiFi - Wifi + Sky TV + Sky Sport", "20.90 € / mese", "3.65", "1 Giga", "Incluso"],
  ["Sky WiFi - Wifi", "22.90 € / mese", "4.25", "1 Giga", "Incluso"],
]);

const MOBILE = table([
  ["Offerte internet e telefonia mobile", "Costo", "Voto", "Giga inclusi", "Velocità", "Chiamate e SMS"],
  ["CoopVoce - Smart", "3.90 € / mese", "3.60", "Internet 0 GB", "-", "Chiamate illimitate; 200 SMS"],
  ["Spusu - Spusu mobile 1", "3.98 € / mese", "3.90", "Internet 1 GB", "300 Mbps", "Chiamate 100 minuti; 100 SMS"],
  ["Optima - Super Mobile Smart", "4.95 € / mese", "4.10", "Internet 100 GB", "60 Mbps", "Chiamate illimitate; 200 SMS"],
  ["Kena Mobile - 4,99 150 GB TOP", "4.99 € / mese", "4.10", "Internet 200 GB", "-", "Chiamate illimitate; 200 SMS"],
]);

const FASTWEB = `<div>Internet + Mobile</div><p>Fastweb Casa Start <s>27,95 €</s> <b>23</b> ,95 € /mese</p><p>Fastweb Mobile Start 9 ,95 € /mese</p>
<p>Fastweb Casa Pro 29,95 € 25,95 €/mese</p><p>Fastweb Casa Pro 29,95 €/mese + Luce Flat Start</p>`;
const BEACTIVE = `<h2>FiberEvolution <b>Base</b></h2><p>13 ,90 €</p><b>Per i primi 6 mesi</b><h2>FiberEvolution <b>Full</b></h2><p>15,90 €</p><b>Per i primi 6 mesi</b>`;

test("numeri all'italiana e col punto", () => {
  assert.equal(num("37,31 € / mese"), 37.31);
  assert.equal(num("15.50 € / mese"), 15.5);
  assert.equal(num("1.234,50 €"), 1234.5);
  assert.equal(num("Incluso"), null);
});

test("luce: tabelle unite, tipo di prezzo e consumo del comparatore", () => {
  const p = parseSoleEnergy(LUCE, "luce");
  assert.equal(p.baseQty, 1492);
  assert.deepEqual(p.rows.map((r) => [r.provider, r.name, r.monthly, r.unitPrice, r.priceType]), [
    ["Sorgenia", "Next Energy Puntuale Luce", 37.31, 0.2026, "variabile"],
    ["Illumia", "Energia Lunga Luce Easy", 37.5, 0.165, "fisso"],
    ["Plenitude", "Fixa Time 24 Click Luce", 42.39, 0.1411, null],
  ]);
  assert.equal(parseSoleEnergy("<p>pagina cambiata</p>", "luce").rows.length, 0);
});

test("gas: consumo in m³ e nessuna riga della luce", () => {
  const p = parseSoleEnergy(GAS, "gas");
  assert.equal(p.baseQty, 180);
  assert.equal(p.rows.length, 2);
  assert.equal(parseSoleEnergy(GAS, "luce").rows.length, 0);
});

test("spesa riscalata sui consumi di casa", () => {
  const row = { provider: "Illumia", name: "X", monthly: 37.5, unitPrice: 0.165, priceType: "fisso" as const };
  assert.equal(scaleEnergy("luce", row, 1492, 1492), 37.5);
  // 1000 kWh in più a (0,165 + 0,065) €/kWh + IVA 10% = 253 € l'anno = 21,08 € al mese.
  assert.equal(scaleEnergy("luce", row, 1492, 2492), 58.58);
  const gas = { provider: "Edison", name: "Y", monthly: 17.22, unitPrice: 0.832, priceType: "variabile" as const };
  // Oltre 480 Smc l'IVA è al 22%.
  assert.ok(scaleEnergy("gas", gas, 180, 800) > scaleEnergy("gas", gas, 180, 480) + (320 * (0.832 + 0.3) * 1.1) / 12);
});

test("consumi dal profilo o stimati dalla spesa", () => {
  assert.deepEqual(consumption({ kwh_year: 2000, smc_year: 300, internet_min_mbps: null, mobile_gb: null }, {}), { kwh: 2000, smc: 300, kwhEstimated: false, smcEstimated: false });
  assert.deepEqual(consumption(null, { luce: { provider: "Sorgenia", monthly: 68.58 } }), { kwh: 2740, smc: 400, kwhEstimated: true, smcEstimated: true });
});

test("internet e mobile dalle tabelle", () => {
  const net = parseSoleInternet(NET);
  assert.deepEqual(net[0], { provider: "Beactive", name: "FiberEvolution Full", monthly: 15.5, activation: 29.5, mbps: 1000 });
  assert.equal(net[1].activation, 0);
  const mob = parseSoleMobile(MOBILE);
  assert.equal(mob.length, 4);
  assert.deepEqual(mob[3], { provider: "Kena Mobile", name: "4,99 150 GB TOP", monthly: 4.99, gb: 200, unlimitedCalls: true, details: "200 GB, Chiamate illimitate, 200 SMS" });
  assert.equal(mob[1].unlimitedCalls, false);
});

test("Fastweb: prezzo per chi ha già Fastweb Mobile; Beactive: mesi di promo", () => {
  assert.deepEqual(parseFastweb(FASTWEB), [{ name: "Casa Start", full: 27.95, mobile: 23.95 }, { name: "Casa Pro", full: 29.95, mobile: 25.95 }]);
  assert.deepEqual([...parseBeactivePromo(BEACTIVE)], [["fiberevolution base", { price: 13.9, months: 6 }], ["fiberevolution full", { price: 15.9, months: 6 }]]);
});

test("controllo completo: filtri, spesa attuale, promo della settimana prima e riepilogo", () => {
  const run = buildRun({
    pages: { luce: LUCE, gas: GAS, internet: NET, telefono: MOBILE, fastweb: FASTWEB, beactive: BEACTIVE },
    profile: null,
    current: { luce: { provider: "Sorgenia", monthly: 68.58 }, internet: { provider: "Fastweb", monthly: 34.95 }, telefono: { provider: "Fastweb Mobile", monthly: 9.95 } },
    prev: [{ category: "telefono", provider: "Kena", name: "4,99 150 GB TOP", monthly_cost: 4.99, regular_cost: null, promo_months: null },
      { category: "internet", provider: "Iren Fibra", name: "Iren Stay Connettività Fibra Internet Casa", monthly_cost: 18.99, regular_cost: 20.99, promo_months: 12 }],
  });
  const names = run.offers.map((o) => `${o.category}:${o.provider}:${o.name}`);
  assert.ok(!names.some((n) => /Giovani|Sky TV/.test(n)), "esclusi giovani e pacchetti TV");
  assert.ok(names.includes("internet:Fastweb:Casa Start (già clienti mobile)"));
  assert.deepEqual(run.offers.filter((o) => o.category === "telefono").map((o) => o.provider), ["Optima", "Kena"], "solo chiamate illimitate e almeno 30 GB");
  const iren = run.offers.find((o) => o.provider === "Iren Fibra")!;
  assert.deepEqual([iren.monthlyCost, iren.regularCost, iren.promoMonths], [18.99, 20.99, 12]);
  const be = run.offers.find((o) => o.provider === "Beactive")!;
  assert.equal(be.monthlyCost, 16.73);
  assert.match(be.conditions!, /primi 6 mesi/);
  assert.ok(run.offers.every((o) => o.url.startsWith("https://")));
  assert.equal(run.offers.find((o) => o.category === "telefono")!.currentProvider, "Fastweb Mobile");
  assert.equal(run.offers.find((o) => o.category === "gas")!.currentMonthly, null);
  assert.equal(run.counts.gas, 2);
  assert.match(run.summary, /^Internet: con .* risparmi circa \d+ € l'anno rispetto a Fastweb/);
  assert.match(run.summary, /Consumi stimati \(2740 kWh e 400 Smc/);
  assert.ok(run.sources.includes("https://www.fastweb.it/adsl-fibra-ottica/"));
});

test("pagine illeggibili: nessuna offerta, così non si spegne niente", () => {
  const run = buildRun({ pages: { luce: "<html>403</html>", internet: null }, profile: null, current: {}, prev: [] });
  assert.equal(run.offers.length, 0);
  assert.deepEqual(run.sources, []);
});
