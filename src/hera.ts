// Headless client for Hera's "Servizi OnLine" portal, replaying what its SPA does:
// Azure AD B2C sign-in (auth code + PKCE) -> access token -> portal session cookie + bill API bearer.
import { readFile, writeFile } from "node:fs/promises";
import makeFetchCookie from "fetch-cookie";
import ky from "ky";
import * as oidc from "openid-client";
import { z } from "zod";

const CLIENT_ID = "40c94bb1-2d83-4ccc-8c72-fde8ad15ed24";
const AUTHORITY = "https://login.gruppohera.it/myheraapp.onmicrosoft.com/B2C_1A_SIGNIN_WEB";
const SCOPE = `openid offline_access https://myheraapp.onmicrosoft.com/${CLIENT_ID}/read`;
const PORTAL = "https://servizionline.gruppohera.it";
const REDIRECT_URI = `${PORTAL}/auth/hera/login`;
const MIDDLEWARE = "https://myhera.gruppohera.it/api/mw/v1/";
const PORTAL_HEADERS = { "X-Bwb-PlatformId": "web", "X-Bwb-Referer": "HERA" };

const B2CSettings = z.object({
  csrf: z.string(),
  transId: z.string(),
  hosts: z.object({ tenant: z.string(), policy: z.string() }),
});

const SelfAssertedResult = z.object({ status: z.string(), message: z.string().optional() });

// Kept between runs so most runs skip the B2C sign-in. The access token (1 h) is all the portal and
// the bill API need: the SPA's /v1/user/tk only echoes back the token posted to /v1/user/cookie.
// The refresh token lasts 24 h from sign-in, B2C's fixed limit for SPA clients; refreshing does
// not extend it, so a full sign-in still happens once a day.
const Session = z.object({
  username: z.string(),
  accessToken: z.string(),
  accessTokenExpiresAt: z.number(),
  refreshToken: z.string().optional(),
  refreshTokenExpiresAt: z.number().optional(),
});
type Session = z.infer<typeof Session>;

// Leave a token this much life, so it does not expire partway through a run.
const EXPIRY_MARGIN_MS = 5 * 60_000;

const Profile = z.looseObject({
  id: z.string(),
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  isDefault: z.boolean().nullish(),
});

const Money = z.union([z.number(), z.string()]).nullish();
// The API sends epoch milliseconds; the bills cache stores the parsed Date as an ISO string.
const DateValue = z.coerce.date().nullish();

// One entry per service billed (the portal's icons), e.g. ELECTRIC, GAS, WATER, OTHER ("Canone Rai").
const BillService = z.looseObject({
  type: z.string(),
  amount: Money,
  description: z.string().nullish(),
});

const Bill = z.looseObject({
  id: z.string(),
  companyName: z.string().nullish(),
  emissionDate: DateValue,
  expireDate: DateValue,
  amount: Money,
  residual: Money,
  paymentStatus: z.string().nullish(), // PAID | UNPAID | EXPIRED | NOT_TO_PAY
  // What the portal shows, e.g. "Pagamento in ricezione" for an UNPAID bill on direct debit.
  paymentStatusTranscoding: z.looseObject({ customerTranscoding: z.string().nullish() }).nullish(),
  documentAvailable: z.boolean().nullish(),
  companyServices: z.array(BillService).nullish(),
});

const ProfileList = z.object({ list: z.array(Profile) });
const BillPage = z.object({ list: z.array(Bill), hasNext: z.boolean().optional() });

// What a run reports on: every profile with its latest bills.
const Account = z.object({
  username: z.string(),
  fetchedAt: z.number(), // epoch ms
  profiles: z.array(z.object({ profile: Profile, bills: z.array(Bill) })),
});

// How long fetched bills are reused before the portal is asked again.
const ACCOUNT_CACHE_MS = 8 * 60 * 60_000;

export type Profile = z.infer<typeof Profile>;
export type Bill = z.infer<typeof Bill>;
export type Account = z.infer<typeof Account>;
export type Credentials = { username: string; password: string };
export type CacheFiles = { session: string | URL; bills: string | URL };

// Profiles and their latest bills. Reuses files.bills for 8 hours after a fetch, without signing
// in; otherwise signs in (see login) and fetches again. Both files hold private data.
export async function fetchAccount(credentials: Credentials, files: CacheFiles): Promise<Account> {
  const cached = await readCache(files.bills, Account);
  const age = cached ? Date.now() - cached.fetchedAt : Infinity;
  if (cached?.username === credentials.username && age >= 0 && age < ACCOUNT_CACHE_MS) return cached;

  const hera = await login(credentials, files.session);
  const profiles = await Promise.all(
    (await hera.profiles()).map(async (profile) => ({ profile, bills: (await hera.bills(profile.id)).list })),
  );
  const account = { username: credentials.username, fetchedAt: Date.now(), profiles };
  await writeFile(files.bills, JSON.stringify(account), { mode: 0o600 });
  return account;
}

// sessionFile caches the tokens between runs; it holds a refresh token, so keep it private.
export async function login(credentials: Credentials, sessionFile: string | URL) {
  const stored = await readCache(sessionFile, Session);
  const cached = stored?.username === credentials.username ? stored : undefined;
  if (cached && cached.accessTokenExpiresAt > Date.now() + EXPIRY_MARGIN_MS) return connect(cached.accessToken);

  const session = (cached && (await refresh(cached))) ?? (await signIn(credentials));
  await writeFile(sessionFile, JSON.stringify(session), { mode: 0o600 });
  return connect(session.accessToken);
}

async function connect(accessToken: string) {
  const portal = cookieClient().extend({ baseUrl: `${PORTAL}/api/`, headers: PORTAL_HEADERS });
  // The portal stores whatever token it is given; a bad one only shows up as a 403 on later calls.
  await portal.post("v1/user/cookie", { json: { token: accessToken } });
  const middleware = ky.create({
    baseUrl: MIDDLEWARE,
    retry: 0,
    headers: { ...PORTAL_HEADERS, Authorization: `Bearer ${accessToken}` },
  });

  return {
    async profiles(): Promise<Profile[]> {
      return ProfileList.parse(await portal.get("profile/list").json()).list;
    },
    async bills(profileId: string, { page = 0, size = 20 } = {}) {
      return BillPage.parse(
        await middleware
          .get(`profile/${encodeURIComponent(profileId)}/bill/list`, {
            searchParams: { pageNumber: page, pageSize: size },
          })
          .json(),
      );
    },
  };
}

async function refresh(session: Session): Promise<Session | undefined> {
  const { refreshToken, refreshTokenExpiresAt = Infinity } = session;
  if (!refreshToken || refreshTokenExpiresAt <= Date.now() + EXPIRY_MARGIN_MS) return undefined;
  try {
    return toSession(session.username, await oidc.refreshTokenGrant(await b2cConfig(), refreshToken));
  } catch (error) {
    if (error instanceof oidc.ResponseBodyError) return undefined; // revoked or expired: sign in again
    throw error;
  }
}

async function signIn({ username, password }: Credentials): Promise<Session> {
  // One cookie jar per sign-in: B2C keeps its transaction state in cookies.
  const http = cookieClient();
  const config = await b2cConfig();

  const codeVerifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const authorizeUrl = oidc.buildAuthorizationUrl(config, {
    redirect_uri: REDIRECT_URI,
    scope: SCOPE,
    state,
    response_mode: "query",
    code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
    code_challenge_method: "S256",
    referrer: "hera",
    env: "prod",
  });

  const signInPage = await http.get(authorizeUrl).text();
  const settingsJson = signInPage.match(/var SETTINGS = (\{.*?\});/s)?.[1];
  if (!settingsJson) throw new Error("Hera sign-in page changed: SETTINGS block not found");
  const settings = B2CSettings.parse(JSON.parse(settingsJson));

  const b2c = `https://login.gruppohera.it${settings.hosts.tenant}`;
  const transaction = { tx: settings.transId, p: settings.hosts.policy };

  const result = SelfAssertedResult.parse(
    await http
      .post(`${b2c}/SelfAsserted`, {
        searchParams: transaction,
        headers: { "X-CSRF-TOKEN": settings.csrf, "X-Requested-With": "XMLHttpRequest" },
        body: new URLSearchParams({ request_type: "RESPONSE", signInName: username, password }),
      })
      .json(),
  );
  if (result.status !== "200") throw new Error(`Hera sign-in rejected: ${result.message ?? result.status}`);

  const confirmed = await http.get(`${b2c}/api/CombinedSigninAndSignup/confirmed`, {
    searchParams: { rememberMe: "false", csrf_token: settings.csrf, ...transaction },
    redirect: "manual",
    throwHttpErrors: false,
  });
  const callback = confirmed.headers.get("location");
  if (!callback?.startsWith(REDIRECT_URI)) {
    throw new Error(
      `Hera sign-in wants an interactive step (HTTP ${confirmed.status}, location: ${callback ?? "none"})`,
    );
  }

  const tokens = await oidc.authorizationCodeGrant(config, new URL(callback), {
    pkceCodeVerifier: codeVerifier,
    expectedState: state,
  });
  return toSession(username, tokens);
}

function toSession(username: string, tokens: oidc.TokenEndpointResponse): Session {
  const expiresAt = (seconds: unknown) => (seconds == null ? undefined : Date.now() + Number(seconds) * 1000);
  return Session.parse({
    username,
    accessToken: tokens.access_token,
    accessTokenExpiresAt: expiresAt(tokens.expires_in) ?? 0,
    refreshToken: tokens.refresh_token,
    refreshTokenExpiresAt: expiresAt(tokens.refresh_token_expires_in),
  });
}

// A cache file's contents, or undefined if it is missing or no longer matches its schema.
async function readCache<T>(file: string | URL, schema: z.ZodType<T>): Promise<T | undefined> {
  try {
    const parsed = schema.safeParse(JSON.parse(await readFile(file, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function cookieClient() {
  const cookieFetch = makeFetchCookie(fetch);
  // ky passes fetch a Request with `redirect` baked in, but fetch-cookie follows redirects itself
  // and only reads `redirect` from init: hand it over so `redirect: "manual"` is honoured.
  return ky.create({
    fetch: (input, init) =>
      cookieFetch(input, { ...init, redirect: input instanceof Request ? input.redirect : init?.redirect }),
    retry: 0,
  });
}

async function b2cConfig() {
  // Not oidc.discovery(): B2C's issuer (…/<tenant-id>/v2.0/) differs from the policy URL,
  // which fails openid-client's issuer check. Load the metadata and trust it as published.
  const metadata = await ky.get(`${AUTHORITY}/v2.0/.well-known/openid-configuration`).json<oidc.ServerMetadata>();
  const config = new oidc.Configuration(metadata, CLIENT_ID, undefined, oidc.None());
  // The client is registered as a SPA; B2C only redeems its codes on cross-origin requests.
  config[oidc.customFetch] = (url, options) =>
    fetch(url, {
      ...options,
      body: options.body as BodyInit, // FetchBody's Uint8Array<ArrayBufferLike> trips lib.dom's BodyInit
      headers: { ...options.headers, Origin: PORTAL },
    });
  return config;
}
