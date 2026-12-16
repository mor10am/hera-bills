# hera-bills

A command-line tool that signs in to Hera's customer portal ([Servizi OnLine](https://servizionline.gruppohera.it)), fetches your utility bills and prints what they cost per service and per month.

Hera bills electricity monthly, but water and gas every two months and waste every few months. Looking at one bill at a time, it is hard to tell what the household actually spends in a month. This tool spreads each bill over the months it covers and gives you one number for that.

This is an unofficial tool, and Hera has nothing to do with it. It calls the same private API the portal's web page uses, so it can break whenever Hera changes the site.

## Requirements

- [Bun](https://bun.sh) 1.4 or newer. Bun runs the TypeScript sources directly, so there is no build step.
- A Hera Servizi OnLine account that signs in with email and password. Accounts that ask for an extra verification step at sign-in are not supported.

## Setup

```sh
bun install
cp .env.example .env
```

Put your portal credentials in `.env`:

```sh
HERA_USERNAME=you@example.com
HERA_PASSWORD=your-password
```

Bun reads `.env` on its own. Git ignores the file.

## Usage

```sh
bun start
```

For every profile on the account the tool prints two tables.

The first lists the latest 20 bills, newest first. Each row has the bill number, company, issue and due date, amount, what is left to pay and the status the portal shows ("Pagata", "Pagamento in ricezione" and so on). The services column compares each service on the bill with its usual cost, for example `GAS (2 mo) under -24%, WATER (2 mo) over +3%`.

The second puts months down the side and services across the top, with totals and averages at the bottom. Below it comes the number most people want:

```
  Average monthly cost   € 212.40    € 2,548.80 a year · € 2,301.15 billed in 12 months
```

In a terminal the output is colored. Red marks an amount more than 10% above that service's average for the months it covers, and green one more than 10% below. Colors are left out when you pipe the output or set `NO_COLOR`.

## Use from AI agents (MCP)

The same data is available to AI agents as an MCP server over stdio. Start it with `bun run mcp`. The server offers two read-only tools.

| Tool | Returns |
| --- | --- |
| `list_bills` | The latest 20 bills per profile, with amounts, dates, payment status and each service compared with its average |
| `bill_statistics` | Totals per month and per service, both averages per service, and `averageMonthlyCost` |

Both take an optional `profileId` and return JSON with a schema the client can read. Amounts are in euros. Both answer from the 8-hour cache described below, and `fetchedAt` says when the data came from Hera.

Agents launch the server from their own working directory, so point Bun at the project with `--cwd`. That is also how Bun finds `.env`. For Claude Code:

```sh
claude mcp add hera-bills -- bun run --cwd /path/to/hera-bills mcp
```

Other clients take the same command in their JSON config:

```json
{
  "mcpServers": {
    "hera-bills": {
      "command": "bun",
      "args": ["run", "--cwd", "/path/to/hera-bills", "mcp"]
    }
  }
}
```

## How the averages work

Each service gets two averages.

**Average / billed month** is the service's total divided by the months it was billed in. A water bill every other month comes out at the size of a typical water bill.

**Average / month** is the service's total divided by the months its bills cover. A bill covers the months since that service's previous bill, so a water bill two months after the last one counts for two. The months without a water bill are included at zero, and this is the figure to budget with. Months after a service's latest bill are not counted, because their bill has not arrived yet. Dividing a year of water by 12 when only 10 months have been billed would make water look cheaper than it is.

The first bill in view has no earlier bill to measure from. It gets the service's usual interval, which is the average gap between its bills.

Each bill's services are compared with the monthly average times the months that bill covers. A two-month gas bill is weighed against two months of gas.

A few details:

- A bill belongs to the month it was issued, not the month it is due.
- Services are the ones the portal shows as icons (`ELECTRIC`, `GAS`, `WATER`, `ENVIRONMENT` for waste), plus extra charges such as `OTHER (Canone Rai)`, the TV licence fee billed with electricity.
- Some older bills list only part of their services. Whatever their breakdown leaves out goes under `UNATTRIBUTED`, so totals always match what was billed.
- All sums are done in cents, so rounding never accumulates.

## Caching

The tool keeps two files in the project folder. Both are readable only by you, and Git ignores both.

`.hera_bills.json` holds the profiles and bills from the last fetch. For 8 hours after that fetch, a run prints from this file without signing in or contacting Hera at all. The first line of the output says when the bills were fetched. Delete the file to fetch again sooner.

`.hera-session.json` holds the sign-in tokens, covered in the next section.

## Sign-in and the session cache

The portal signs you in through Azure AD B2C. The tool replays what the portal's web page does. It posts your email and password to the B2C sign-in form, exchanges the returned code for tokens (authorization code with PKCE) and hands the access token to the portal.

The tokens are saved in `.hera-session.json` in the project folder, readable only by you, so most runs never send your password.

| Session state | What a run does |
| --- | --- |
| Access token valid for 5 more minutes | Uses it, no sign-in |
| Access token expired, refresh token still valid | Gets new tokens with the refresh token |
| No session, refresh token expired or rejected | Full sign-in with your password |

The access token lasts an hour. The refresh token lasts 24 hours from sign-in, and refreshing does not extend it, so the tool still does a full sign-in about once a day. That is B2C's fixed limit for web-app clients.

The file holds a refresh token, which works like a password until it expires. Git ignores it.

If a run fails with HTTP 403 even though you signed in recently, Hera has rejected the cached token. Delete `.hera-session.json` and run again.

## Development

```sh
bun test            # statistics tests
bun run typecheck   # tsc; Bun itself does not check types
```

| File | What it does |
| --- | --- |
| `src/main.ts` | Command-line entry point. Prints the tables for each profile. |
| `src/mcp.ts` | MCP server entry point with the `list_bills` and `bill_statistics` tools. |
| `src/account.ts` | Reads the credentials and loads the account data. Both entry points use it. |
| `src/hera.ts` | Portal client. Sign-in, both caches, and the profile and bill API with its schemas. |
| `src/stats.ts` | Splits bills by service and month and computes the totals and averages. |
| `src/report.ts` | Terminal output with cli-table3 and `styleText` colors. |
| `src/stats.test.ts` | Tests for `stats.ts`. |

The client validates every response with zod. If Hera changes a field, the run stops with an error that names the field. It does not print wrong numbers.

## Limitations

- Only the latest 20 bills are fetched, about a year of history. The portal has older pages, but they reach back to old prices and would skew the averages.
- Fixed charges such as the Canone Rai can look odd. When Hera skips it one month and doubles it the next, the comparison shows large swings for a fee that never changed.
- The tool reads bills only. It cannot pay them or download the PDFs.
