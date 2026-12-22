import { z } from "zod";
import { server } from "../server.js";
import { getSlackClient, getSlackWriteClient } from "../slack/client.js";
import type { Message, Reaction } from "../slack/types.js";
import { mapSlackError, formatErrorForMcp } from "../utils/errors.js";
import { buildCursorPaginationResult } from "../utils/pagination.js";

interface SlackReaction {
  name?: string;
  count?: number;
  users?: string[];
}

interface SlackMessage {
  ts?: string;
  user?: string;
  text?: string;
  thread_ts?: string;
  reply_count?: number;
  reactions?: SlackReaction[];
}

function mapMessage(msg: SlackMessage): Message {
  const reactions: Reaction[] = (msg.reactions ?? []).map((r) => ({
    name: r.name ?? "",
    count: r.count ?? 0,
    users: r.users ?? [],
  }));

  return {
    ts: msg.ts ?? "",
    userId: msg.user ?? "",
    text: msg.text ?? "",
    threadTs: msg.thread_ts ?? null,
    replyCount: msg.reply_count ?? null,
    reactions,
  };
}

const reactionSchema = z.object({
  name: z.string().describe("Emoji name"),
  count: z.number().describe("Number of users who reacted"),
  users: z.array(z.string()).describe("User IDs who reacted"),
});

const messageSchema = z.object({
  ts: z.string().describe("Message timestamp (unique identifier)"),
  userId: z.string().describe("ID of the user who sent the message"),
  text: z.string().describe("Message text content"),
  threadTs: z.string().nullable().describe("Thread parent timestamp, if in a thread"),
  replyCount: z.number().nullable().describe("Number of replies, if thread parent"),
  reactions: z.array(reactionSchema).describe("Reactions on the message"),
});

const messagesOutputSchema = {
  messages: z.array(messageSchema).describe("List of messages"),
  nextCursor: z
    .string()
    .nullable()
    .describe("Cursor for next page, null if no more results"),
  hasMore: z.boolean().describe("Whether more results are available"),
};

const channelHistoryInputSchema = {
  channel_id: z.string().describe("Channel ID (e.g., C1234567890)"),
  limit: z
    .number()
    .min(1)
    .max(1000)
    .optional()
    .describe("Maximum messages to return (default: 50)"),
  cursor: z
    .string()
    .optional()
    .describe("Pagination cursor from previous response"),
  oldest: z.string().optional().describe("Only messages after this timestamp"),
  latest: z.string().optional().describe("Only messages before this timestamp"),
};

server.registerTool(
  "get_channel_history",
  {
    description: "Retrieve message history from a specific channel",
    inputSchema: channelHistoryInputSchema,
    outputSchema: messagesOutputSchema,
  },
  async ({ channel_id, limit, cursor, oldest, latest }) => {
    try {
      const client = getSlackClient();
      const response = await client.conversations.history({
        channel: channel_id,
        limit: limit ?? 50,
        cursor: cursor ?? undefined,
        oldest: oldest ?? undefined,
        latest: latest ?? undefined,
      });

      if (!response.ok) {
        throw new Error(response.error ?? "Unknown Slack API error");
      }

      const messages = (response.messages ?? []).map((msg) =>
        mapMessage(msg as SlackMessage)
      );

      const result = buildCursorPaginationResult(
        messages,
        response.response_metadata
      );

      const output = {
        messages: result.items,
        nextCursor: result.nextCursor,
        hasMore: result.hasMore,
      };

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(output, null, 2),
          },
        ],
        structuredContent: output,
      };
    } catch (error) {
      const mcpError = mapSlackError(error, { channelId: channel_id });
      return formatErrorForMcp(mcpError);
    }
  }
);

const threadRepliesInputSchema = {
  channel_id: z.string().describe("Channel ID containing the thread"),
  thread_ts: z.string().describe("Timestamp of the parent message"),
  limit: z
    .number()
    .min(1)
    .max(1000)
    .optional()
    .describe("Maximum replies to return (default: 50)"),
  cursor: z
    .string()
    .optional()
    .describe("Pagination cursor from previous response"),
};

server.registerTool(
  "get_thread_replies",
  {
    description:
      "Retrieve all replies in a message thread, including the parent message",
    inputSchema: threadRepliesInputSchema,
    outputSchema: messagesOutputSchema,
  },
  async ({ channel_id, thread_ts, limit, cursor }) => {
    try {
      const client = getSlackClient();
      const response = await client.conversations.replies({
        channel: channel_id,
        ts: thread_ts,
        limit: limit ?? 50,
        cursor: cursor ?? undefined,
      });

      if (!response.ok) {
        throw new Error(response.error ?? "Unknown Slack API error");
      }

      const messages = (response.messages ?? []).map((msg) =>
        mapMessage(msg as SlackMessage)
      );

      const result = buildCursorPaginationResult(
        messages,
        response.response_metadata
      );

      const output = {
        messages: result.items,
        nextCursor: result.nextCursor,
        hasMore: result.hasMore,
      };

      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(output, null, 2),
          },
        ],
        structuredContent: output,
      };
    } catch (error) {
      const mcpError = mapSlackError(error, {
        channelId: channel_id,
        threadTs: thread_ts,
      });
      return formatErrorForMcp(mcpError);
    }
  }
);

const writeMessageInputSchema = {
  channel_id: z.string().trim().min(1).describe("Slack channel or DM conversation ID"),
  text: z.string().min(1).max(40000).describe("Message text in Slack mrkdwn"),
  thread_ts: z.string().regex(/^\d+\.\d+$/).optional()
    .describe("Parent message timestamp for a thread reply"),
};

const writeAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

server.registerTool(
  "send_message",
  {
    description: "Send a Slack message or thread reply. Requires chat:write.",
    annotations: writeAnnotations,
    inputSchema: writeMessageInputSchema,
    outputSchema: {
      channelId: z.string(),
      ts: z.string().describe("Timestamp of the posted message"),
    },
  },
  async ({ channel_id, text, thread_ts }) => {
    try {
      const response = await getSlackWriteClient().chat.postMessage({
        channel: channel_id,
        text,
        thread_ts,
      });
      if (!response.channel || !response.ts) {
        throw new Error("Slack did not return the channel and timestamp for the posted message");
      }
      const output = { channelId: response.channel, ts: response.ts };
      return {
        content: [{ type: "text" as const, text: JSON.stringify(output, null, 2) }],
        structuredContent: output,
      };
    } catch (error) {
      return formatErrorForMcp(mapSlackError(error, { channelId: channel_id, threadTs: thread_ts }));
    }
  }
);

server.registerTool(
  "schedule_message",
  {
    description: "Schedule a Slack message or thread reply. Requires chat:write.",
    annotations: writeAnnotations,
    inputSchema: {
      ...writeMessageInputSchema,
      post_at: z.number().int().positive().describe("Future send time in Unix seconds"),
    },
    outputSchema: {
      channelId: z.string(),
      scheduledMessageId: z.string().describe("Slack ID of the scheduled message"),
      postAt: z.number().describe("Scheduled send time in Unix seconds"),
    },
  },
  async ({ channel_id, text, thread_ts, post_at }) => {
    try {
      const response = await getSlackWriteClient().chat.scheduleMessage({
        channel: channel_id,
        text,
        thread_ts,
        post_at,
      });
      if (!response.channel || !response.scheduled_message_id || response.post_at === undefined) {
        throw new Error("Slack did not return the details for the scheduled message");
      }
      const output = {
        channelId: response.channel,
        scheduledMessageId: response.scheduled_message_id,
        postAt: response.post_at,
      };
      return {
        content: [{ type: "text" as const, text: JSON.stringify(output, null, 2) }],
        structuredContent: output,
      };
    } catch (error) {
      return formatErrorForMcp(mapSlackError(error, { channelId: channel_id, threadTs: thread_ts }));
    }
  }
);
