import { z } from "zod";
import { server } from "../server.js";
import { getSlackClient } from "../slack/client.js";
import type { Channel } from "../slack/types.js";
import { mapSlackError, formatErrorForMcp } from "../utils/errors.js";
import { buildCursorPaginationResult } from "../utils/pagination.js";

export const conversationTypes = z.enum(["public_channel", "private_channel", "im", "mpim"]);

const listChannelsInputSchema = {
  types: z.array(conversationTypes).min(1).optional()
    .describe("Conversation types to list (default: public_channel)"),
  limit: z
    .number()
    .min(1)
    .max(1000)
    .optional()
    .describe("Maximum number of channels to return (default: 100)"),
  cursor: z
    .string()
    .optional()
    .describe("Pagination cursor from previous response"),
  exclude_archived: z
    .boolean()
    .optional()
    .describe("Exclude archived channels (default: true)"),
};

const channelSchema = z.object({
  id: z.string().describe("Channel ID"),
  name: z.string().describe("Channel name"),
  topic: z.string().nullable().describe("Channel topic"),
  purpose: z.string().nullable().describe("Channel purpose"),
  memberCount: z.number().describe("Number of members in the channel"),
  isArchived: z.boolean().describe("Whether the channel is archived"),
  created: z.number().describe("Unix timestamp when channel was created"),
  userId: z.string().optional().describe("Other participant's user ID for a direct message"),
});

const listChannelsOutputSchema = {
  channels: z.array(channelSchema).describe("List of channels"),
  nextCursor: z
    .string()
    .nullable()
    .describe("Cursor for next page, null if no more results"),
  hasMore: z.boolean().describe("Whether more results are available"),
};

server.registerTool(
  "list_channels",
  {
    description: "List accessible channels or direct-message conversations in the Slack workspace",
    inputSchema: listChannelsInputSchema,
    outputSchema: listChannelsOutputSchema,
  },
  async ({ types, limit, cursor, exclude_archived }) => {
    try {
      const client = getSlackClient();
      const response = await client.conversations.list({
        types: types?.join(",") ?? "public_channel",
        limit: limit ?? 100,
        cursor: cursor ?? undefined,
        exclude_archived: exclude_archived ?? true,
      });

      if (!response.ok) {
        throw new Error(response.error ?? "Unknown Slack API error");
      }

      const channels: (Channel & { userId?: string })[] = (response.channels ?? []).map((ch) => ({
        id: ch.id ?? "",
        name: ch.name ?? "",
        topic: ch.topic?.value ?? null,
        purpose: ch.purpose?.value ?? null,
        memberCount: ch.num_members ?? 0,
        isArchived: ch.is_archived ?? false,
        created: ch.created ?? 0,
        ...(ch.is_im && ch.user && { userId: ch.user }),
      }));

      const result = buildCursorPaginationResult(
        channels,
        response.response_metadata
      );

      const output = {
        channels: result.items,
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
      const mcpError = mapSlackError(error);
      return formatErrorForMcp(mcpError);
    }
  }
);
