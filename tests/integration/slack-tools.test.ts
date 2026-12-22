import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { server } from "../../src/server.js";
import { resetSlackClient } from "../../src/slack/client.js";
import "../../src/tools/channels.js";
import "../../src/tools/messages.js";
import "../../src/tools/refresh.js";
import "../../src/tools/search.js";
import "../../src/tools/users.js";

describe("Slack MCP tools", () => {
  const client = new Client({ name: "slack-tools-test", version: "1.0.0" });
  const slack = vi.fn<typeof fetch>();

  beforeAll(async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterAll(async () => {
    await client.close();
    await server.close();
  });

  beforeEach(() => {
    vi.stubEnv("SLACK_BOT_TOKEN", undefined);
    vi.stubEnv("SLACK_USER_TOKEN", "xoxp-test-token");
    vi.stubEnv("SLACK_COOKIE_D", undefined);
    vi.stubGlobal("fetch", slack);
    slack.mockReset();
  });

  afterEach(() => {
    resetSlackClient();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  function expectSlackRequest(method: string, values: Record<string, string>, call = 0) {
    const [url, options] = slack.mock.calls[call]!;
    expect(String(url)).toBe(`https://slack.com/api/${method}`);
    const headers = new Headers(options?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${process.env.SLACK_USER_TOKEN}`);
    expect(headers.has("cookie")).toBe(false);
    expect(Object.fromEntries(new URLSearchParams(String(options?.body)))).toMatchObject(values);
  }

  it("posts a message and returns the Slack timestamp", async () => {
    slack.mockResolvedValueOnce(Response.json({ ok: true, channel: "D123", ts: "12.345" }));

    const result = await client.callTool({
      name: "send_message",
      arguments: { channel_id: "D123", text: "An update from the project team" },
    });

    expectSlackRequest("chat.postMessage", { channel: "D123", text: "An update from the project team" });
    expect(result.structuredContent).toEqual({ channelId: "D123", ts: "12.345" });
  });

  it("schedules a thread reply and returns its Slack ID and send time", async () => {
    const postAt = Math.floor(Date.now() / 1000) + 3600;
    slack.mockResolvedValueOnce(Response.json({
      ok: true, channel: "C123", scheduled_message_id: "Q123", post_at: postAt,
    }));

    const result = await client.callTool({
      name: "schedule_message",
      arguments: { channel_id: "C123", text: "Reminder", thread_ts: "12.345", post_at: postAt },
    });

    expectSlackRequest("chat.scheduleMessage", {
      channel: "C123", text: "Reminder", thread_ts: "12.345", post_at: String(postAt),
    });
    expect(result.structuredContent).toEqual({
      channelId: "C123", scheduledMessageId: "Q123", postAt,
    });
  });

  it("reports a missing write scope from Slack", async () => {
    slack.mockResolvedValueOnce(Response.json({ ok: false, error: "missing_scope", needed: "chat:write" }));

    const result = await client.callTool({
      name: "send_message", arguments: { channel_id: "C123", text: "Hello" },
    });

    expect(result).toMatchObject({
      isError: true,
      content: [{ text: expect.stringMatching(/missing_scope.*chat:write/) }],
    });
  });

  it("reports a failed Slack write without automatically sending it again", async () => {
    slack.mockRejectedValue(new TypeError("connection interrupted"));

    const result = await client.callTool({
      name: "send_message", arguments: { channel_id: "C123", text: "Hello" },
    });

    expect(result.isError).toBe(true);
    expect(slack).toHaveBeenCalledTimes(1);
  });

  it("passes search types and cursors and returns grouped results from each page", async () => {
    const results = {
      messages: [{ channel_id: "D123", content: "Project update" }],
      channels: [{ name: "project", channel_type: "private_channel" }],
      files: [{ file_id: "F123", title: "Project plan" }],
      users: [{ user_id: "U123", full_name: "Project Lead" }],
    };
    slack
      .mockResolvedValueOnce(Response.json({ ok: true, results, response_metadata: { next_cursor: "more" } }))
      .mockResolvedValueOnce(Response.json({
        ok: true, results: {}, page_limit_reached: true,
        response_metadata: { next_cursor: "", warnings: ["search_page_limit_reached"] },
      }));
    const search = {
      query: "project",
      content_types: ["messages", "channels", "files", "users"],
      channel_types: ["public_channel", "private_channel", "im", "mpim"],
    };

    const first = await client.callTool({ name: "search_context", arguments: search });
    expectSlackRequest("assistant.search.context", {
      query: "project",
      content_types: "messages,channels,files,users",
      channel_types: "public_channel,private_channel,im,mpim",
    });
    expect(first.structuredContent).toEqual({
      results, nextCursor: "more", pageLimitReached: false, warnings: [],
    });

    const next = await client.callTool({
      name: "search_context", arguments: { ...search, cursor: first.structuredContent?.nextCursor },
    });
    expectSlackRequest("assistant.search.context", { query: "project", cursor: "more" }, 1);
    expect(next.structuredContent).toMatchObject({
      nextCursor: null, pageLimitReached: true, warnings: ["search_page_limit_reached"],
    });
  });

  it("returns direct-message conversation IDs and the OAuth user's accessible profile email", async () => {
    slack
      .mockResolvedValueOnce(Response.json({
        ok: true, channels: [{ id: "D123", is_im: true, user: "U123" }],
      }))
      .mockResolvedValueOnce(Response.json({
        ok: true, user: { id: "U123", profile: { email: "person@example.com" } },
      }));

    const conversations = await client.callTool({ name: "list_channels", arguments: { types: ["im", "mpim"] } });
    const profile = await client.callTool({ name: "get_user_profile", arguments: { user_id: "U123" } });

    expectSlackRequest("conversations.list", { types: "im,mpim" });
    expect(conversations.structuredContent).toMatchObject({ channels: [{ id: "D123", userId: "U123" }] });
    expectSlackRequest("users.info", { user: "U123" }, 1);
    expect(profile.structuredContent).toMatchObject({ profile: { email: "person@example.com" } });
  });

  it("keeps OAuth tokens out of browser-session refresh", async () => {
    vi.stubEnv("SLACK_USER_TOKEN", "xoxe.xoxp-test-token");
    vi.stubEnv("SLACK_WORKSPACE", "test-workspace");

    const result = await client.callTool({ name: "refresh_credentials", arguments: {} });

    expect(result.structuredContent).toMatchObject({
      success: false, error: { code: "REFRESH_NOT_AVAILABLE" },
    });
    expect(slack).not.toHaveBeenCalled();
  });
});
