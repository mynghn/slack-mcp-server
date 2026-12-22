import { z } from "zod";
import type { AssistantSearchContextResponse } from "@slack/web-api";
import { server } from "../server.js";
import { getAuthType, getSlackClient, isSearchAvailable } from "../slack/client.js";
import type { SearchResult, PagePaginationResult } from "../slack/types.js";
import { mapSlackError, formatErrorForMcp, AUTH_ERRORS } from "../utils/errors.js";
import { conversationTypes } from "./channels.js";

interface SlackSearchMatch {
  ts?: string;
  text?: string;
  user?: string;
  username?: string;
  channel?: {
    id?: string;
    name?: string;
  };
  permalink?: string;
}

interface SlackSearchMessages {
  matches?: SlackSearchMatch[];
  total?: number;
  page?: number;
  paging?: {
    count?: number;
    total?: number;
    page?: number;
    pages?: number;
  };
}

function mapSearchResult(match: SlackSearchMatch): SearchResult {
  return {
    ts: match.ts ?? "",
    text: match.text ?? "",
    userId: match.user ?? "",
    username: match.username ?? "",
    channelId: match.channel?.id ?? "",
    channelName: match.channel?.name ?? "",
    permalink: match.permalink ?? "",
  };
}

const searchMessagesInputSchema = {
  query: z
    .string()
    .describe(
      "Search query (supports Slack search modifiers: from:, in:, before:, after:)"
    ),
  sort: z
    .enum(["score", "timestamp"])
    .optional()
    .describe("Sort order (default: score)"),
  sort_dir: z
    .enum(["asc", "desc"])
    .optional()
    .describe("Sort direction (default: desc)"),
  count: z
    .number()
    .min(1)
    .max(100)
    .optional()
    .describe("Results per page (default: 20)"),
  page: z.number().min(1).optional().describe("Page number (default: 1)"),
};

const searchResultSchema = z.object({
  ts: z.string().describe("Message timestamp"),
  text: z.string().describe("Message text content"),
  userId: z.string().describe("ID of the user who sent the message"),
  username: z.string().describe("Username of the sender"),
  channelId: z.string().describe("ID of the channel containing the message"),
  channelName: z.string().describe("Name of the channel"),
  permalink: z.string().describe("Direct link to the message"),
});

const searchMessagesOutputSchema = {
  results: z.array(searchResultSchema).describe("Search results"),
  total: z.number().describe("Total number of matching messages"),
  page: z.number().describe("Current page number"),
  pageCount: z.number().describe("Total number of pages"),
};

server.registerTool(
  "search_messages",
  {
    description:
      "Search messages with browser-session authentication. Use search_context with an OAuth user token.",
    inputSchema: searchMessagesInputSchema,
    outputSchema: searchMessagesOutputSchema,
  },
  async ({ query, sort, sort_dir, count, page }) => {
    // Check if search is available (requires user token auth)
    if (!isSearchAvailable()) {
      return {
        content: [
          {
            type: "text" as const,
            text: `Error: search_requires_user_token - ${AUTH_ERRORS.SEARCH_REQUIRES_USER_TOKEN}`,
          },
        ],
        isError: true,
      };
    }

    try {
      const client = getSlackClient();
      const response = await client.search.messages({
        query,
        sort: sort ?? "score",
        sort_dir: sort_dir ?? "desc",
        count: count ?? 20,
        page: page ?? 1,
      });

      if (!response.ok) {
        throw new Error(response.error ?? "Unknown Slack API error");
      }

      const messages = response.messages as SlackSearchMessages | undefined;
      const matches = messages?.matches ?? [];
      const paging = messages?.paging;

      const results = matches.map(mapSearchResult);

      const paginationResult: PagePaginationResult<SearchResult> = {
        items: results,
        total: paging?.total ?? results.length,
        page: paging?.page ?? 1,
        pageCount: paging?.pages ?? 1,
      };

      const output = {
        results: paginationResult.items,
        total: paginationResult.total,
        page: paginationResult.page,
        pageCount: paginationResult.pageCount,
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

server.registerTool(
  "search_context",
  {
    description: "Search Slack messages, files, channels, and users with a Slack OAuth user token",
    annotations: { readOnlyHint: true },
    inputSchema: {
      query: z.string().min(1).describe("Slack search query or question"),
      content_types: z.array(z.enum(["messages", "files", "channels", "users"]))
        .min(1).optional().describe("Result types (default: messages)"),
      channel_types: z.array(conversationTypes).min(1).optional()
        .describe("Conversation types to search (default: public_channel)"),
      cursor: z.string().optional().describe("Cursor from the previous page"),
      limit: z.number().int().min(1).max(20).optional().describe("Results per page (default: 20)"),
      sort: z.enum(["score", "timestamp"]).optional().describe("Sort order (default: score)"),
      sort_dir: z.enum(["asc", "desc"]).optional().describe("Sort direction (default: desc)"),
    },
    outputSchema: {
      results: z.record(z.string(), z.unknown()).describe("Slack search results grouped by type"),
      nextCursor: z.string().nullable().describe("Cursor for the next page"),
      pageLimitReached: z.boolean().describe("Slack's pagination limit was reached"),
      warnings: z.array(z.string()).describe("Warnings returned by Slack"),
    },
  },
  async ({ content_types, channel_types, ...search }) => {
    try {
      if (getAuthType() !== "oauth-user") {
        return formatErrorForMcp({
          code: "search_requires_oauth_user_token",
          message: "Set SLACK_USER_TOKEN to a Slack OAuth user token.",
          retryable: false,
        });
      }

      // The WebClient sends form data. Slack documents these filters as comma-separated form values.
      const response = await getSlackClient().apiCall("assistant.search.context", {
        ...search,
        content_types: content_types?.join(","),
        channel_types: channel_types?.join(","),
      }) as AssistantSearchContextResponse & { page_limit_reached?: boolean };
      const warnings = response.response_metadata?.warnings ?? [];
      const output = {
        results: { ...response.results },
        nextCursor: response.response_metadata?.next_cursor || null,
        pageLimitReached: response.page_limit_reached === true
          || warnings.includes("search_page_limit_reached"),
        warnings,
      };

      return {
        content: [{ type: "text" as const, text: JSON.stringify(output, null, 2) }],
        structuredContent: output,
      };
    } catch (error) {
      return formatErrorForMcp(mapSlackError(error));
    }
  }
);
