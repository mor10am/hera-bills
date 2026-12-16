import { expect, test } from "bun:test";
import type { Bill } from "./hera.ts";
import { compareToAverage, statistics, UNATTRIBUTED } from "./stats.ts";

const bill = (id: string, issued: string, amount: number, services: [string, number, string?][]): Bill => ({
  id,
  emissionDate: new Date(`${issued}T00:00:00Z`),
  amount,
  companyServices: services.map(([type, amount, description]) => ({ type, amount, description })),
});

const bills = [
  bill("jan", "2026-01-14", 100.1, [["ELECTRIC", 91.1], ["OTHER", 9, "Canone Rai"]]),
  bill("feb", "2026-02-11", 120.2, [["ELECTRIC", 120.2]]),
  bill("mar", "2026-03-05", 210, [["GAS", 100], ["GAS", 50], ["WATER", 60]]),
  bill("may", "2026-05-08", 210, [["WATER", 80]]), // gas missing from the breakdown
];

test("sums cost per service per month in cents, keeping what the breakdown misses", () => {
  const stats = statistics(bills);
  expect(stats.months).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05"]);
  expect(stats.services).toEqual(["ELECTRIC", "GAS", "OTHER (Canone Rai)", UNATTRIBUTED, "WATER"]);
  expect(Object.fromEntries(stats.cost.get("ELECTRIC")!)).toEqual({ "2026-01": 9110, "2026-02": 12020 });
  expect(Object.fromEntries(stats.cost.get("GAS")!)).toEqual({ "2026-03": 15000 });
  expect(Object.fromEntries(stats.cost.get(UNATTRIBUTED)!)).toEqual({ "2026-05": 13000 });
});

test("averages each service over its billed months and over the months its bills cover", () => {
  const { billedMonthAverage, monthlyAverage } = statistics(bills);
  expect(billedMonthAverage.get("WATER")).toBe((6000 + 8000) / 2);
  // Two bills two months apart, the first one assumed to cover two months as well.
  expect(monthlyAverage.get("WATER")).toBe((6000 + 8000) / 4);
  expect(monthlyAverage.get("ELECTRIC")).toBe((9110 + 12020) / 2); // billed monthly: unchanged
});

test("weighs each bill against the monthly average over the months it covers", () => {
  const stats = statistics(bills);
  expect(compareToAverage(bills[3]!, stats)).toEqual([
    { service: UNATTRIBUTED, cents: 13000, expectedCents: 13000, months: 5, percent: 0 }, // billed once: the whole period
    { service: "WATER", cents: 8000, expectedCents: 3500 * 2, months: 2, percent: 14 }, // March to May
  ]);
  // The first water bill's predecessor is out of view: it gets the usual two-month interval.
  expect(compareToAverage(bills[2]!, stats).find((c) => c.service === "WATER")?.months).toBe(2);
});

test("totals per month and overall, unbilled months counting as 0", () => {
  const stats = statistics(bills);
  expect(Object.fromEntries(stats.monthTotal)).toEqual({
    "2026-01": 10010, "2026-02": 12020, "2026-03": 21000, "2026-04": 0, "2026-05": 21000,
  });
  expect(stats.total).toBe(64030);
  expect(stats.totalBilledMonthAverage).toBe(64030 / 4);
  expect(stats.totalMonthlyAverage).toBe([...stats.monthlyAverage.values()].reduce((a, b) => a + b));
});
