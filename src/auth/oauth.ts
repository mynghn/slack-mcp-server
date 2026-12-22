import { createHash, randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import {
  WebAPIPlatformError,
  WebClient,
  type OauthV2AccessResponse,
} from "@slack/web-api";
import { z } from "zod";

export const slackOAuthRedirect = new URL("http://localhost:43187/slack/oauth/callback");
const loginTimeoutMs = 5 * 60 * 1000;

// Keep these in sync with oauth_config.scopes.user in slack-app-manifest.yml.
const userScopes = [
  "search:read.public", "search:read.private", "search:read.im", "search:read.mpim",
  "search:read.files", "search:read.users",
  "channels:read", "groups:read", "im:read", "mpim:read",
  "channels:history", "groups:history", "im:history", "mpim:history",
  "users:read", "users:read.email", "chat:write",
];

export const slackOAuthCredential = z.object({
  token: z.string().regex(/^(?:xoxp-|xoxe\.xoxp-)\S+$/),
  expiresAt: z.number().int().positive().optional(),
}).refine(({ token, expiresAt }) => !token.startsWith("xoxe.") || expiresAt !== undefined);

export type SlackOAuthCredential = z.infer<typeof slackOAuthCredential>;

export async function loginWithSlack(
  clientId: string,
  openBrowser: (url: URL) => Promise<void>,
  save: (credential: SlackOAuthCredential) => Promise<void>,
): Promise<void> {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  const url = new URL("https://slack.com/oauth/v2/authorize");
  url.search = new URLSearchParams({
    client_id: clientId,
    scope: "",
    user_scope: userScopes.join(","),
    redirect_uri: slackOAuthRedirect.href,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();

  const server = createServer({ headersTimeout: 5_000, requestTimeout: 5_000 });
  let timer: NodeJS.Timeout | undefined;

  try {
    await new Promise<void>((resolve, reject) => {
      let accepted = false;
      timer = setTimeout(() => reject(new Error("Slack sign-in timed out. Run login again.")), loginTimeoutMs);
      server.once("error", (error: NodeJS.ErrnoException) => {
        reject(new Error(`Could not listen for Slack's callback at ${slackOAuthRedirect.href} (${error.code ?? "listen failed"}).`));
      });

      server.on("request", async (request, response) => {
        if (request.method !== "GET" || request.headers.host !== slackOAuthRedirect.host ||
            !request.url?.startsWith("/") || request.url.startsWith("//")) {
          reply(response, 404, "This page is only for the Slack sign-in callback.");
          return;
        }

        const callback = new URL(request.url, slackOAuthRedirect);
        if (callback.pathname !== slackOAuthRedirect.pathname) {
          reply(response, 404, "This page is only for the Slack sign-in callback.");
          return;
        }
        const params = callback.searchParams;
        if (params.getAll("state").length !== 1 || params.get("state") !== state) {
          reply(response, 400, "This callback does not match the pending Slack sign-in.");
          return;
        }
        if (accepted) {
          reply(response, 409, "This Slack sign-in callback was already accepted.");
          return;
        }

        accepted = true;
        clearTimeout(timer);
        try {
          if (params.has("error")) throw new Error("Slack authorization was declined or failed.");
          const code = params.get("code");
          if (!code || params.getAll("code").length !== 1) {
            throw new Error("Slack did not return an authorization code.");
          }
          const credential = await exchangeCode(clientId, code, verifier);
          await save(credential);
          reply(response, 200, "Slack authorization saved. You can close this tab.", resolve);
        } catch (error) {
          reply(response, 400, "Slack sign-in failed. Check the terminal for details.", () => reject(error));
        }
      });

      server.listen(Number(slackOAuthRedirect.port), "127.0.0.1", () => {
        void openBrowser(url).catch(() => {
          if (!accepted) reject(new Error("Could not open the browser for Slack sign-in."));
        });
      });
    });
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}

function reply(response: ServerResponse, status: number, message: string, done?: () => void): void {
  if (response.destroyed) {
    done?.();
    return;
  }
  response.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  if (done) response.once("close", done);
  response.end(message);
}

async function exchangeCode(clientId: string, code: string, verifier: string): Promise<SlackOAuthCredential> {
  const startedAt = Date.now();
  const client = new WebClient(undefined, {
    timeout: 15_000,
    retryConfig: { retries: 0 },
    rejectRateLimitedCalls: true,
  });
  let result: OauthV2AccessResponse;
  try {
    // The SDK's typed method requires a client secret. Slack's public-client PKCE flow uses the verifier.
    result = await client.apiCall("oauth.v2.access", {
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: slackOAuthRedirect.href,
    }) as OauthV2AccessResponse;
  } catch (error) {
    const code = error instanceof WebAPIPlatformError ? error.data.error : undefined;
    const detail = code && /^[a-z0-9_]+$/.test(code) ? ` (${code})` : "";
    throw new Error(`Slack's OAuth token exchange failed${detail}.`);
  }

  const user = result.authed_user;
  const lifetime = user?.expires_in;
  if (lifetime !== undefined && (!Number.isSafeInteger(lifetime) || lifetime <= 0)) {
    throw new Error("Slack returned an invalid OAuth token lifetime.");
  }
  const credential = slackOAuthCredential.safeParse({
    token: user?.access_token,
    expiresAt: lifetime === undefined ? undefined : startedAt + lifetime * 1000,
  });
  if (!credential.success || user?.token_type !== "user") {
    throw new Error("Slack did not return a usable OAuth user token.");
  }
  const granted = new Set(user.scope?.split(",").map((scope) => scope.trim()));
  const missing = userScopes.filter((scope) => !granted.has(scope));
  if (missing.length > 0) {
    throw new Error(`Slack did not grant these required user scopes: ${missing.join(", ")}.`);
  }
  return credential.data;
}
