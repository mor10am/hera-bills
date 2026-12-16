// Cost statistics over a set of bills, split by service and by the month each bill was issued.
// Amounts are in cents so sums stay exact.
import type { Bill } from "./hera.ts";

// Part of a bill that its service breakdown does not account for: some older bills list only
// some of their services (e.g. WATER but not GAS). Kept so totals match what was billed.
export const UNATTRIBUTED = "UNATTRIBUTED";

export type Statistics = {
  months: string[]; // YYYY-MM, every month from the first bill to the last, billed or not
  services: string[];
  cost: Map<string, Map<string, number>>; // service -> month -> cents
  billedMonthAverage: Map<string, number>; // service total / months the service was billed in
  // service total / months its bills cover. Water, gas and waste are billed every few months, so
  // the months between their bills count too; months after the last bill do not, as they are not
  // billed yet (dividing by the calendar span would undercount those services).
  monthlyAverage: Map<string, number>;
  // service -> billed month -> months that bill covers; a bill is weighed against the monthly
  // average times that.
  coveredMonths: Map<string, Map<string, number>>;
  serviceTotal: Map<string, number>;
  monthTotal: Map<string, number>; // every month, 0 when nothing was billed
  total: number;
  totalBilledMonthAverage: number; // total / months with any bill
  totalMonthlyAverage: number; // sum of the services' monthly averages: the average monthly cost
};

// expectedCents: the service's monthly average times the months the bill covers.
// percent: how far cents is from expectedCents, rounded.
export type Comparison = { service: string; cents: number; expectedCents: number; months: number; percent: number };

export function serviceLabel(service: { type: string; description?: string | null }) {
  return service.description ? `${service.type} (${service.description})` : service.type;
}

export function billMonth(bill: Bill) {
  if (!bill.emissionDate) throw new Error(`Bill ${bill.id} has no issue date, so no month to count it in`);
  return bill.emissionDate.toISOString().slice(0, 7);
}

// What the bill cost per service, in cents.
export function serviceCosts(bill: Bill): Map<string, number> {
  const costs = new Map<string, number>();
  for (const service of bill.companyServices ?? []) add(costs, serviceLabel(service), cents(service.amount));
  const rest = cents(bill.amount) - sum(costs.values());
  if (rest !== 0) add(costs, UNATTRIBUTED, rest);
  return costs;
}

export function statistics(bills: Bill[]): Statistics {
  const cost = new Map<string, Map<string, number>>();
  for (const bill of bills) {
    for (const [service, amount] of serviceCosts(bill)) {
      add(getOrCreate(cost, service), billMonth(bill), amount);
    }
  }
  const services = [...cost.keys()].sort();
  const billed = [...new Set([...cost.values()].flatMap((byMonth) => [...byMonth.keys()]))].sort();
  const months = monthRange(billed[0], billed.at(-1));
  const coveredMonths = new Map(
    [...cost].map(([service, byMonth]) => [service, monthsCovered([...byMonth.keys()].sort(), months.length)]),
  );
  const perService = (average: (total: number, service: string, byMonth: Map<string, number>) => number) =>
    new Map([...cost].map(([service, byMonth]) => [service, average(sum(byMonth.values()), service, byMonth)]));
  const monthlyAverage = perService((total, service) => total / sum(coveredMonths.get(service)!.values()));
  const monthTotal = new Map(months.map((month) => [month, sum([...cost.values()].map((byMonth) => byMonth.get(month) ?? 0))]));
  const total = sum(monthTotal.values());
  return {
    months,
    services,
    cost,
    billedMonthAverage: perService((total, _, byMonth) => total / byMonth.size),
    monthlyAverage,
    coveredMonths,
    serviceTotal: perService((total) => total),
    monthTotal,
    total,
    totalBilledMonthAverage: total / billed.length,
    totalMonthlyAverage: sum(monthlyAverage.values()),
  };
}

// What the service would cost in that month's bill at its monthly average, given the months the bill covers.
export function expectedCents(stats: Statistics, service: string, month: string) {
  return (stats.monthlyAverage.get(service) ?? 0) * (stats.coveredMonths.get(service)?.get(month) ?? 1);
}

export function percentFrom(cents: number, expected: number) {
  return expected === 0 ? 0 : Math.round(((cents - expected) / expected) * 100);
}

// Each of the bill's services against what that service costs, on average, over the months the bill covers.
export function compareToAverage(bill: Bill, stats: Statistics): Comparison[] {
  const month = billMonth(bill);
  return [...serviceCosts(bill)]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([service, amount]) => {
      const months = stats.coveredMonths.get(service)?.get(month) ?? 1;
      const expected = stats.monthlyAverage.has(service) ? expectedCents(stats, service, month) : amount;
      return { service, cents: amount, expectedCents: expected, months, percent: percentFrom(amount, expected) };
    });
}

// A bill covers the months since the service's previous bill. The first bill's previous one is
// out of view, so it gets the service's usual interval: the whole period if it was billed once.
function monthsCovered(billedMonths: string[], periodMonths: number): Map<string, number> {
  const index = billedMonths.map(monthIndex);
  const first = index[0]!;
  const last = index.at(-1)!;
  const usual = index.length > 1 ? (last - first) / (index.length - 1) : periodMonths;
  return new Map(billedMonths.map((month, i) => [month, i === 0 ? usual : index[i]! - index[i - 1]!]));
}

function monthRange(first: string | undefined, last: string | undefined) {
  if (!first || !last) return [];
  const months = [];
  for (let i = monthIndex(first); i <= monthIndex(last); i++) {
    months.push(`${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`);
  }
  return months;
}

function monthIndex(month: string) {
  const [year, monthOfYear] = month.split("-").map(Number);
  return year! * 12 + monthOfYear! - 1;
}

export function sum(values: Iterable<number>) {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

function cents(amount: number | string | null | undefined) {
  return Math.round(Number(amount ?? 0) * 100);
}

function add(map: Map<string, number>, key: string, amount: number) {
  map.set(key, (map.get(key) ?? 0) + amount);
}

function getOrCreate(map: Map<string, Map<string, number>>, key: string) {
  let value = map.get(key);
  if (!value) map.set(key, (value = new Map()));
  return value;
}
