import { z } from "zod";
import { styleText } from "node:util";
import { fetchAccount } from "./hera.ts";
import { printBills, printStatistics } from "./report.ts";
import { statistics } from "./stats.ts";

const env = z
  .object({ HERA_USERNAME: z.string().min(1), HERA_PASSWORD: z.string().min(1) })
  .parse(process.env);

const account = await fetchAccount(
  { username: env.HERA_USERNAME, password: env.HERA_PASSWORD },
  {
    session: new URL("../.hera-session.json", import.meta.url),
    bills: new URL("../.hera_bills.json", import.meta.url),
  },
);
const fetchedAt = new Date(account.fetchedAt).toLocaleString();
console.log(styleText("dim", `Bills fetched ${fetchedAt}; delete .hera_bills.json to fetch them again sooner than 8 hours.`));

for (const { profile, bills } of account.profiles) {
  const stats = statistics(bills);
  console.log(`\n${[profile.firstName, profile.lastName].filter(Boolean).join(" ")} (${profile.id})`);
  printBills(bills, stats);
  printStatistics(stats);
}
