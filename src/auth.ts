#!/usr/bin/env node
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { legacySessionCredential, promptForLegacySession } from "./auth/legacy.js";
import { loginWithSlack, slackOAuthCredential } from "./auth/oauth.js";
import { setOAuthUserCredential, updateClientCredentials } from "./slack/client.js";

const execFileAsync = promisify(execFile);
const usage = "Usage: slack-mcp <login|start> [--legacy]";

async function main(args: string[]): Promise<void> {
  if (args.length === 0 || (args.length === 1 && args[0] === "--help")) {
    console.error(usage);
    return;
  }
  const [command, flag, ...extra] = args;
  if ((command !== "login" && command !== "start") ||
      (flag !== undefined && flag !== "--legacy") || extra.length > 0) {
    throw new Error(usage);
  }
  if (process.platform !== "darwin") {
    throw new Error("The Slack authentication helper requires macOS Keychain. Start the server directly for environment-token authentication.");
  }

  const legacy = flag === "--legacy";
  const loginCommand = legacy ? "slack-mcp login --legacy" : "slack-mcp login";
  const { AsyncEntry } = await import("@napi-rs/keyring").catch(() => {
    throw new Error("Could not load macOS Keychain support. Reinstall dependencies and build the server.");
  });
  const entry = new AsyncEntry("slack-mcp-server", legacy ? "legacy-session" : "oauth-user");

  if (command === "login") {
    const save = async (credential: { token: string }) => {
      try {
        await entry.setPassword(JSON.stringify(credential));
      } catch {
        throw new Error("Could not save Slack authorization in macOS Keychain.");
      }
    };
    if (legacy) {
      await save(await promptForLegacySession());
    } else {
      const clientId = process.env.SLACK_CLIENT_ID?.trim();
      if (!clientId || !/^\d+\.\d+$/.test(clientId)) {
        throw new Error("Set SLACK_CLIENT_ID to the Client ID shown in your Slack app settings.");
      }
      await loginWithSlack(clientId, async (url) => {
        await execFileAsync("/usr/bin/open", [url.href]);
        console.error("Waiting for Slack authorization in your browser.");
      }, save);
    }
    console.error("Slack authorization saved in macOS Keychain.");
    return;
  }

  let stored: string | null;
  try {
    stored = await entry.getPassword();
  } catch {
    throw new Error("Could not read Slack authorization from macOS Keychain.");
  }
  if (!stored) throw new Error(`Slack authorization is missing. Run ${loginCommand} first.`);

  let value: unknown;
  const invalid = `Saved Slack authorization is invalid. Run ${loginCommand} again.`;
  try {
    value = JSON.parse(stored);
  } catch {
    throw new Error(invalid);
  }
  if (legacy) {
    const parsed = legacySessionCredential.safeParse(value);
    if (!parsed.success) throw new Error(invalid);
    // Keep Keychain as the source. The legacy refresh path uses a separate credential file.
    process.env.SLACK_REFRESH_ENABLED = "false";
    updateClientCredentials(parsed.data.token, parsed.data.cookie);
  } else {
    const parsed = slackOAuthCredential.safeParse(value);
    if (!parsed.success) throw new Error(invalid);
    setOAuthUserCredential(parsed.data.token, parsed.data.expiresAt);
  }
  await import("./index.js");
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Error ? error.message : "Slack authentication failed.");
  process.exitCode = 1;
});
