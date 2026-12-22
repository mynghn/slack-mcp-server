import { createHash } from "node:crypto";
import { request } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loginWithSlack, slackOAuthRedirect } from "../../src/auth/oauth.js";
import {
  getAuthType,
  getSlackClient,
  getSlackWriteClient,
  resetSlackClient,
  setOAuthUserCredential,
} from "../../src/slack/client.js";

function callback(params: URLSearchParams): Promise<{ status?: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1",
      port: slackOAuthRedirect.port,
      path: `${slackOAuthRedirect.pathname}?${params}`,
      headers: { Host: slackOAuthRedirect.host },
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (part) => { body += part; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

afterEach(() => {
  resetSlackClient();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("browser-based Slack OAuth setup", () => {
  it("rejects an unrelated or duplicate callback and saves the scoped user token with PKCE", async () => {
    let browser: Promise<{ invalidStatus?: number; duplicateStatus?: number; successStatus?: number }> | undefined;
    let requestUrl: URL | undefined;
    const slack = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({
      ok: true,
      authed_user: {
        token_type: "user",
        access_token: "xoxe.xoxp-test-token",
        expires_in: 60,
        scope: requestUrl?.searchParams.get("user_scope"),
        refresh_token: "discarded-by-the-setup-helper",
      },
    }));
    vi.stubGlobal("fetch", slack);
    let releaseSave!: () => void;
    const saving = new Promise<void>((resolve) => { releaseSave = resolve; });
    const save = vi.fn(() => saving);

    await loginWithSlack("123.456", async (url) => {
      requestUrl = url;
      browser = (async () => {
        const invalid = await callback(new URLSearchParams({ state: "unrelated", code: "wrong" }));
        const params = new URLSearchParams({
          state: url.searchParams.get("state")!,
          code: "slack-test-code",
        });
        const success = callback(params);
        let duplicate;
        try {
          await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
          duplicate = await callback(params);
        } finally {
          releaseSave();
        }
        return { invalidStatus: invalid.status, duplicateStatus: duplicate.status, successStatus: (await success).status };
      })();
      await browser;
    }, save);

    expect(await browser).toEqual({ invalidStatus: 400, duplicateStatus: 409, successStatus: 200 });
    expect(requestUrl?.origin).toBe("https://slack.com");
    expect(requestUrl?.pathname).toBe("/oauth/v2/authorize");
    expect(requestUrl?.searchParams.get("code_challenge_method")).toBe("S256");
    expect(requestUrl?.searchParams.get("redirect_uri")).toBe(slackOAuthRedirect.href);
    expect(requestUrl?.searchParams.get("scope")).toBe("");
    const scopes = requestUrl!.searchParams.get("user_scope")!.split(",");
    expect(scopes).toHaveLength(17);
    expect(scopes).toEqual(expect.arrayContaining(["search:read.private", "chat:write"]));
    expect(slack).toHaveBeenCalledTimes(1);
    const [exchangeUrl, exchangeRequest] = slack.mock.calls[0]!;
    const form = new URLSearchParams(String(exchangeRequest?.body));
    expect(String(exchangeUrl)).toBe("https://slack.com/api/oauth.v2.access");
    expect(form.get("code")).toBe("slack-test-code");
    expect(form.get("client_id")).toBe("123.456");
    expect(form.get("redirect_uri")).toBe(slackOAuthRedirect.href);
    expect(form.has("client_secret")).toBe(false);
    expect(createHash("sha256").update(form.get("code_verifier")!).digest("base64url"))
      .toBe(requestUrl?.searchParams.get("code_challenge"));
    expect(save).toHaveBeenCalledExactlyOnceWith({
      token: "xoxe.xoxp-test-token", expiresAt: expect.any(Number),
    });
  });

  it("leaves the saved authorization alone when Slack returns an incomplete grant", async () => {
    const slack = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      ok: true,
      authed_user: { token_type: "user", access_token: "xoxp-test-token", scope: "users:read" },
    }));
    vi.stubGlobal("fetch", slack);
    const save = vi.fn(async () => {});

    await expect(loginWithSlack("123.456", async (url) => {
      await callback(new URLSearchParams({ state: url.searchParams.get("state")!, code: "test" }));
    }, save)).rejects.toThrow(/did not grant.*chat:write/);

    expect(save).not.toHaveBeenCalled();
  });

  it("uses the managed OAuth grant for both Slack clients, then stops using it when it expires", async () => {
    vi.stubEnv("SLACK_BOT_TOKEN", "xoxb-test-token");
    vi.stubEnv("SLACK_USER_TOKEN", "xoxc-test-token");
    vi.stubEnv("SLACK_COOKIE_D", "xoxd-test-cookie");
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const slack = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", slack);

    expect(getAuthType()).toBe("bot");
    setOAuthUserCredential("xoxp-managed-token", 2_000);
    expect(getAuthType()).toBe("oauth-user");
    await getSlackClient().auth.test();
    await getSlackWriteClient().chat.postMessage({ channel: "C123", text: "Hello" });
    expect(slack).toHaveBeenCalledTimes(2);
    for (const [, options] of slack.mock.calls) {
      const headers = new Headers(options?.headers);
      expect(headers.get("authorization")).toBe("Bearer xoxp-managed-token");
      expect(headers.has("cookie")).toBe(false);
    }

    now.mockReturnValue(2_000);
    expect(() => getSlackClient()).toThrow(/expired.*login/);
    expect(() => getSlackWriteClient()).toThrow(/expired.*login/);
  });
});
