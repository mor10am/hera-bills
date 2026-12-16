// Terminal output: the bill list, and the cost statistics as a table with the averages called out.
// styleText leaves colors out when stdout is not a terminal or NO_COLOR is set.
import { styleText } from "node:util";
import Table, { type Cell } from "cli-table3";
import type { Bill } from "./hera.ts";
import { compareToAverage, sum, type Comparison, type Statistics } from "./stats.ts";

type Style = Parameters<typeof styleText>[0];

// How far from its average an amount must be to be colored as high or low.
const NOTABLE_PERCENT = 10;

export function printBills(bills: Bill[], stats: Statistics) {
  const rows = bills.map((bill) => [
    bill.id,
    bill.companyName ?? "",
    compareToAverage(bill, stats).map(describe).join(", "),
    bill.emissionDate?.toISOString().slice(0, 10) ?? "",
    bill.expireDate?.toISOString().slice(0, 10) ?? "",
    amount(bill.amount),
    amount(bill.residual),
    bill.paymentStatusTranscoding?.customerTranscoding ?? bill.paymentStatus ?? "",
  ]);
  console.log(
    table(
      ["Bill", "Company", "Services vs average", "Issued", "Due", "Amount", "Residual", "Status"],
      ["left", "left", "left", "left", "left", "right", "right", "left"],
      rows,
    ),
  );
}

// Months down, services across, then the totals and both averages below a rule.
export function printStatistics({ months, services, cost, billedMonthAverage, monthlyAverage, coveredMonths }: Statistics) {
  const monthTotal = (month: string) => sum(services.map((service) => cost.get(service)?.get(month) ?? 0));
  const grandTotal = sum(months.map(monthTotal));
  const billedMonths = months.filter((month) => monthTotal(month) !== 0).length;
  const averageMonth = sum(services.map((service) => monthlyAverage.get(service) ?? 0));

  const monthRows = months.map((month) => [
    month,
    ...services.map((service) => {
      const amount = cost.get(service)?.get(month);
      if (amount === undefined) return styleText("dim", "·");
      const expected = (monthlyAverage.get(service) ?? 0) * (coveredMonths.get(service)?.get(month) ?? 1);
      return toned(euros(amount), percentFrom(amount, expected));
    }),
    toned(styleText("bold", euros(monthTotal(month))), percentFrom(monthTotal(month), averageMonth)),
  ]);
  const summaryRow = (label: string, amount: (service: string) => number, total: number, style: Style) =>
    [label, ...services.map((service) => euros(amount(service))), euros(total)].map((text) => styleText(style, text));

  console.log(`\n${styleText("bold", "Cost per month")} ${styleText("dim", `${months[0]} to ${months.at(-1)}, EUR`)}`);
  console.log(
    table(
      ["Month", ...services, "TOTAL"],
      ["left", ...services.map(() => "right" as const), "right"],
      [
        ...monthRows,
        ruleAbove(summaryRow("Total", (service) => sum(cost.get(service)?.values() ?? []), grandTotal, "bold")),
        summaryRow("Average / billed month", (service) => billedMonthAverage.get(service) ?? 0, grandTotal / billedMonths, "dim"),
        ruleAbove(summaryRow("Average / month", (service) => monthlyAverage.get(service) ?? 0, averageMonth, ["bold", "cyan"])),
      ],
    ),
  );
  console.log(
    `\n  ${styleText("bold", "Average monthly cost")}  ${styleText(["bold", "inverse", "cyan"], ` € ${euros(averageMonth)} `)}` +
      `   ${styleText("dim", `€ ${euros(averageMonth * 12)} a year · € ${euros(grandTotal)} billed in ${months.length} months`)}`,
  );
  console.log(
    styleText(
      "dim",
      `  Average / month counts the months between bills. ${styleText("red", "Red")}/${styleText("green", "green")}: ` +
        `over/under the average for the months billed by more than ${NOTABLE_PERCENT}%.`,
    ),
  );
}

function describe({ service, cents, expectedCents, months }: Comparison) {
  const label = months === 1 ? service : `${service} (${Number(months.toFixed(1))} mo)`;
  const percent = percentFrom(cents, expectedCents);
  if (percent === 0) return `${label} at average`;
  return toned(percent > 0 ? `${label} over +${percent}%` : `${label} under ${percent}%`, percent);
}

function percentFrom(cents: number, expectedCents: number) {
  return expectedCents === 0 ? 0 : Math.round(((cents - expectedCents) / expectedCents) * 100);
}

function toned(text: string, percent: number) {
  if (percent >= NOTABLE_PERCENT) return styleText("red", text);
  if (percent <= -NOTABLE_PERCENT) return styleText("green", text);
  return text;
}

const amountFormat = new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function euros(cents: number) {
  return amountFormat.format(cents / 100);
}

function amount(value: number | string | null | undefined) {
  return value == null ? "" : amountFormat.format(Number(value));
}

// Interior lines are off, except above the first row (under the header) and above any row
// wrapped in ruleAbove.
const NO_RULE = { mid: "", "left-mid": "", "mid-mid": "", "right-mid": "" };
const RULE = { mid: "─", "left-mid": "├", "mid-mid": "┼", "right-mid": "┤" };

type Row = string[] | { ruled: string[] };

function ruleAbove(cells: string[]): Row {
  return { ruled: cells };
}

function table(head: string[], colAligns: ("left" | "right")[], rows: Row[]) {
  const box = new Table({ head, colAligns, chars: NO_RULE, style: { head: ["bold"], border: ["dim"] } });
  rows.forEach((row, i) => {
    const ruled = !Array.isArray(row) || i === 0;
    const cells = Array.isArray(row) ? row : row.ruled;
    box.push(ruled ? cells.map((content): Cell => ({ content, chars: RULE })) : cells);
  });
  return box.toString();
}
