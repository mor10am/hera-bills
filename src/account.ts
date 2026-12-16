// The account data both entry points report on, with credentials from the environment (.env)
// and the caches kept in the project folder whatever the working directory.
import { z } from "zod";
import { fetchAccount } from "./hera.ts";

const Env = z.object({ HERA_USERNAME: z.string().min(1), HERA_PASSWORD: z.string().min(1) });

export function loadAccount() {
  const env = Env.safeParse(process.env);
  if (!env.success) throw new Error("Set HERA_USERNAME and HERA_PASSWORD, e.g. in the project's .env file");
  return fetchAccount(
    { username: env.data.HERA_USERNAME, password: env.data.HERA_PASSWORD },
    {
      session: new URL("../.hera-session.json", import.meta.url),
      bills: new URL("../.hera_bills.json", import.meta.url),
    },
  );
}
