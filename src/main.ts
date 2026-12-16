import { styleText } from "node:util";
import { loadAccount } from "./account.ts";
import { printBills, printStatistics } from "./report.ts";
import { statistics } from "./stats.ts";

const account = await loadAccount();
const fetchedAt = new Date(account.fetchedAt).toLocaleString();
console.log(styleText("dim", `Bills fetched ${fetchedAt}; delete .hera_bills.json to fetch them again sooner than 8 hours.`));

for (const { profile, bills } of account.profiles) {
  const stats = statistics(bills);
  console.log(`\n${[profile.firstName, profile.lastName].filter(Boolean).join(" ")} (${profile.id})`);
  printBills(bills, stats);
  printStatistics(stats);
}
