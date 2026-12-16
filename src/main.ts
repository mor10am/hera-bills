import { z } from "zod";
import { login } from "./hera.ts";
import { printBills, printStatistics } from "./report.ts";
import { statistics } from "./stats.ts";

const env = z
  .object({ HERA_USERNAME: z.string().min(1), HERA_PASSWORD: z.string().min(1) })
  .parse(process.env);

const hera = await login(
  { username: env.HERA_USERNAME, password: env.HERA_PASSWORD },
  new URL("../.hera-session.json", import.meta.url),
);

for (const profile of await hera.profiles()) {
  const { list } = await hera.bills(profile.id);
  const stats = statistics(list);
  console.log(`\n${[profile.firstName, profile.lastName].filter(Boolean).join(" ")} (${profile.id})`);
  printBills(list, stats);
  printStatistics(stats);
}
