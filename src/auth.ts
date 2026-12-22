#!/usr/bin/env node
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loginWithSlack, slackOAuthCredential } from "./auth/oauth.js";
import { setOAuthUserCredential } from "./slack/client.js";

const execFileAsync = promisify(execFile);
const usage = "Usage: slack-mcp <login|start>";

async function main(args: string[]): Promise<void> {
  if (args.length === 0 || (args.length === 1 && args[0] === "--help")) {
    console.error(usage);
    return;
  }
  const [command] = args;
  if (args.length !== 1 || (command !== "login" && command !== "start")) {
    throw new Error(usage);
  }
  if (process.platform !== "darwin") {
    throw new Error("The Slack authentication helper requires macOS Keychain. Start the server directly for environment-token authentication.");
  }

  const { AsyncEntry } = await import("@napi-rs/keyring").catch(() => {
    throw new Error("Could not load macOS Keychain support. Reinstall dependencies and build the server.");
  });
  const entry = new AsyncEntry("slack-mcp-server", "oauth-user");

  if (command === "login") {
    const clientId = process.env.SLACK_CLIENT_ID?.trim();
    if (!clientId || !/^\d+\.\d+$/.test(clientId)) {
      throw new Error("Set SLACK_CLIENT_ID to the Client ID shown in your Slack app settings.");
    }
    await loginWithSlack(
      clientId,
      async (url) => {
        await execFileAsync("/usr/bin/open", [url.href]);
        console.error("Waiting for Slack authorization in your browser.");
      },
      async (credential) => {
        try {
          await entry.setPassword(JSON.stringify(credential));
        } catch {
          throw new Error("Could not save Slack authorization in macOS Keychain.");
        }
      },
    );
    console.error("Slack authorization saved in macOS Keychain.");
    return;
  }

  let stored: string | null;
  try {
    stored = await entry.getPassword();
  } catch {
    throw new Error("Could not read Slack authorization from macOS Keychain.");
  }
  if (!stored) throw new Error("Slack authorization is missing. Run slack-mcp login first.");

  let value: unknown;
  const invalid = "Saved Slack authorization is invalid. Run slack-mcp login again.";
  try {
    value = JSON.parse(stored);
  } catch {
    throw new Error(invalid);
  }
  const parsed = slackOAuthCredential.safeParse(value);
  if (!parsed.success) throw new Error(invalid);

  const { token, expiresAt } = parsed.data;
  setOAuthUserCredential(token, expiresAt);
  await import("./index.js");
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Error ? error.message : "Slack authentication failed.");
  process.exitCode = 1;
});
