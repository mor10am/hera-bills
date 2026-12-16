// MCP server over stdio: the bills and their statistics as read-only tools for AI agents.
// stdout carries the protocol, so nothing else may print to it.
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { loadAccount } from "./account.ts";
import type { Account } from "./hera.ts";
import { compareToAverage, statistics } from "./stats.ts";

const FRESHNESS = "Data is cached for up to 8 hours after it was fetched from Hera; fetchedAt says when.";

const Input = z.object({
  profileId: z.string().optional().describe("Only this profile; all profiles when left out"),
});

const ServiceComparison = z.object({
  service: z.string().describe("ELECTRIC, GAS, WATER, ENVIRONMENT (waste), OTHER (<description>) or UNATTRIBUTED"),
  amount: z.number().describe("EUR billed for this service on this bill"),
  coveredMonths: z.number().describe("Months the bill covers: since this service's previous bill"),
  expectedAmount: z.number().describe("EUR: the service's average monthly cost times coveredMonths"),
  percentFromAverage: z.number().describe("amount against expectedAmount in whole percent; positive means over"),
});

const BillsOutput = z.object({
  fetchedAt: z.string(),
  profiles: z.array(
    z.object({
      profileId: z.string(),
      name: z.string(),
      bills: z.array(
        z.object({
          id: z.string(),
          company: z.string().nullable(),
          issued: z.string().nullable().describe("YYYY-MM-DD"),
          due: z.string().nullable().describe("YYYY-MM-DD"),
          amount: z.number().describe("EUR"),
          residual: z.number().describe("EUR still to pay"),
          paymentStatus: z.string().nullable().describe("PAID, UNPAID, EXPIRED or NOT_TO_PAY"),
          status: z.string().nullable().describe("The status as the portal words it, in Italian"),
          services: z.array(ServiceComparison),
        }),
      ),
    }),
  ),
});

const StatisticsOutput = z.object({
  fetchedAt: z.string(),
  profiles: z.array(
    z.object({
      profileId: z.string(),
      name: z.string(),
      from: z.string().describe("YYYY-MM of the first bill"),
      to: z.string().describe("YYYY-MM of the last bill"),
      total: z.number().describe("EUR billed in the period"),
      averageMonthlyCost: z.number().describe("EUR: the sum of the services' averagePerMonth"),
      averagePerBilledMonth: z.number().describe("EUR: total over the months with any bill"),
      services: z.array(
        z.object({
          service: z.string(),
          total: z.number().describe("EUR"),
          averagePerMonth: z
            .number()
            .describe("EUR: total over the months its bills cover, the months between bills included"),
          averagePerBilledMonth: z.number().describe("EUR: total over the months it was billed in"),
        }),
      ),
      months: z.array(
        z.object({
          month: z.string().describe("YYYY-MM"),
          total: z.number().describe("EUR billed that month, 0 if nothing"),
          services: z.record(z.string(), z.number()).describe("EUR per service billed that month"),
        }),
      ),
    }),
  ),
});

const server = new McpServer({ name: "hera-bills", version: "1.0.0" });

server.registerTool(
  "list_bills",
  {
    title: "List Hera bills",
    description:
      "The latest 20 utility bills per profile from Hera's Servizi OnLine portal, newest first, with amounts, " +
      "due dates, payment status and, per service, how the amount compares with that service's average. " +
      FRESHNESS,
    inputSchema: Input,
    outputSchema: BillsOutput,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  },
  async ({ profileId }) => {
    const account = await loadAccount();
    const output = {
      fetchedAt: new Date(account.fetchedAt).toISOString(),
      profiles: selectProfiles(account, profileId).map(({ profile, bills }) => {
        const stats = statistics(bills);
        return {
          profileId: profile.id,
          name: profileName(profile),
          bills: bills.map((bill) => ({
            id: bill.id,
            company: bill.companyName ?? null,
            issued: day(bill.emissionDate),
            due: day(bill.expireDate),
            amount: Number(bill.amount ?? 0),
            residual: Number(bill.residual ?? 0),
            paymentStatus: bill.paymentStatus ?? null,
            status: bill.paymentStatusTranscoding?.customerTranscoding ?? null,
            services: compareToAverage(bill, stats).map((comparison) => ({
              service: comparison.service,
              amount: euros(comparison.cents),
              coveredMonths: Number(comparison.months.toFixed(2)),
              expectedAmount: euros(comparison.expectedCents),
              percentFromAverage: comparison.percent,
            })),
          })),
        };
      }),
    };
    return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
  },
);

server.registerTool(
  "bill_statistics",
  {
    title: "Hera cost statistics",
    description:
      "What the household pays Hera, from the latest 20 bills per profile: totals per month and per service, " +
      "and the average monthly cost. Water, gas and waste are billed every few months, so averagePerMonth " +
      "spreads each bill over the months it covers; averageMonthlyCost is the figure to budget with. " +
      FRESHNESS,
    inputSchema: Input,
    outputSchema: StatisticsOutput,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  },
  async ({ profileId }) => {
    const account = await loadAccount();
    const output = {
      fetchedAt: new Date(account.fetchedAt).toISOString(),
      profiles: selectProfiles(account, profileId).map(({ profile, bills }) => {
        const stats = statistics(bills);
        return {
          profileId: profile.id,
          name: profileName(profile),
          from: stats.months[0] ?? "",
          to: stats.months.at(-1) ?? "",
          total: euros(stats.total),
          averageMonthlyCost: euros(stats.totalMonthlyAverage),
          averagePerBilledMonth: euros(stats.totalBilledMonthAverage),
          services: stats.services.map((service) => ({
            service,
            total: euros(stats.serviceTotal.get(service)!),
            averagePerMonth: euros(stats.monthlyAverage.get(service)!),
            averagePerBilledMonth: euros(stats.billedMonthAverage.get(service)!),
          })),
          months: stats.months.map((month) => ({
            month,
            total: euros(stats.monthTotal.get(month)!),
            services: Object.fromEntries(
              stats.services.flatMap((service) => {
                const cents = stats.cost.get(service)?.get(month);
                return cents === undefined ? [] : [[service, euros(cents)]];
              }),
            ),
          })),
        };
      }),
    };
    return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
  },
);

function selectProfiles(account: Account, profileId: string | undefined) {
  if (profileId === undefined) return account.profiles;
  const match = account.profiles.filter(({ profile }) => profile.id === profileId);
  if (match.length === 0) {
    const known = account.profiles.map(({ profile }) => profile.id).join(", ");
    throw new Error(`No profile ${profileId}; this account has ${known}`);
  }
  return match;
}

function profileName(profile: Account["profiles"][number]["profile"]) {
  return [profile.firstName, profile.lastName].filter(Boolean).join(" ");
}

function day(date: Date | null | undefined) {
  return date ? date.toISOString().slice(0, 10) : null;
}

function euros(cents: number) {
  return Math.round(cents) / 100;
}

await server.connect(new StdioServerTransport());
