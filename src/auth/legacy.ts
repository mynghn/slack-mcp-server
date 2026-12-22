import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { z } from "zod";

export const legacySessionCredential = z.object({
  token: z.string().regex(/^xoxc-[^\s\x00-\x1f\x7f]+$/),
  cookie: z.string().regex(/^xoxd-[^\s;,\x00-\x1f\x7f]+$/),
});

export async function promptForLegacySession(): Promise<z.infer<typeof legacySessionCredential>> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw new Error("Run legacy credential setup in an interactive terminal.");
  }
  const quietOutput = new Writable({
    write(_chunk, _encoding, done) { done(); },
  });
  const input = createInterface({
    input: process.stdin,
    output: quietOutput,
    terminal: true,
    historySize: 0,
  });
  const controller = new AbortController();
  const stop = () => controller.abort();
  input.once("SIGINT", stop);
  input.once("close", stop);

  async function readSecret(prompt: string): Promise<string> {
    process.stderr.write(prompt);
    try {
      return (await input.question("", { signal: controller.signal })).trim();
    } finally {
      process.stderr.write("\n");
    }
  }

  try {
    const token = await readSecret("Slack session token (xoxc-): ");
    const cookie = await readSecret("Slack d cookie value (xoxd-): ");
    const parsed = legacySessionCredential.safeParse({ token, cookie });
    if (!parsed.success) {
      throw new Error("Enter a valid xoxc- session token and xoxd- d cookie value.");
    }
    return parsed.data;
  } catch (error) {
    if (controller.signal.aborted) throw new Error("Legacy Slack credential setup was cancelled.");
    throw error;
  } finally {
    input.close();
  }
}
