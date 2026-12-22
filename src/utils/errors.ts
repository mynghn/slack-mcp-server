import { ErrorCode } from "@slack/web-api";
import type { SlackMcpError, RefreshErrorCode } from "../slack/types.js";

/**
 * Error class for credential refresh failures
 */
export class RefreshError extends Error {
  readonly code: RefreshErrorCode;
  readonly retryable: boolean;
  readonly timestamp: Date;
  readonly attempt: number;

  constructor(
    code: RefreshErrorCode,
    message: string,
    options?: { retryable?: boolean; attempt?: number }
  ) {
    super(message);
    this.name = "RefreshError";
    this.code = code;
    this.retryable = options?.retryable ?? isRetryableRefreshError(code);
    this.timestamp = new Date();
    this.attempt = options?.attempt ?? 1;
  }

  /**
   * Converts the error to a plain object for serialization
   */
  toJSON(): {
    code: RefreshErrorCode;
    message: string;
    timestamp: Date;
    attempt: number;
    retryable: boolean;
  } {
    return {
      code: this.code,
      message: this.message,
      timestamp: this.timestamp,
      attempt: this.attempt,
      retryable: this.retryable,
    };
  }
}

/**
 * Determines if a refresh error code is retryable
 */
export function isRetryableRefreshError(code: RefreshErrorCode): boolean {
  const retryableCodes: RefreshErrorCode[] = [
    "NETWORK_ERROR",
    "RATE_LIMITED",
    "STORAGE_ERROR",
    "REFRESH_IN_PROGRESS",
  ];
  return retryableCodes.includes(code);
}

// Authentication error messages
export const AUTH_ERRORS = {
  NO_AUTH_CONFIGURED:
    "No authentication configured. " +
    "Set SLACK_BOT_TOKEN for bot authentication or SLACK_USER_TOKEN for user authentication. " +
    "Browser session tokens also require SLACK_COOKIE_D.",

  MISSING_COOKIE:
    "SLACK_COOKIE_D is required when using SLACK_USER_TOKEN. " +
    "User token authentication requires both the token and the session cookie.",

  SEARCH_REQUIRES_USER_TOKEN:
    "Legacy search requires browser-session authentication. " +
    "Use search_context with an OAuth user token.",
} as const;

/**
 * Masks a credential value for safe logging/display.
 * Short values (8 chars or less) are completely masked.
 * Longer values show first 4 and last 4 characters.
 */
export function maskCredential(value: string): string {
  if (value.length <= 8) return "***";
  return value.slice(0, 4) + "***" + value.slice(-4);
}

const ERROR_MESSAGES: Record<string, string> = {
  rate_limited: "Rate limited by Slack API",
  invalid_auth: "Invalid Slack token. Please check your authentication credentials",
  missing_scope: "Token lacks required scope",
  channel_not_found: "Channel not found or not accessible",
  user_not_found: "User not found",
  not_in_channel: "Authenticated account is not a member of this channel",
  thread_not_found: "Thread not found",
};

const RETRYABLE_ERRORS = new Set(["rate_limited", "internal_error"]);

export interface ErrorContext {
  channelId?: string;
  userId?: string;
  threadTs?: string;
}

export function mapSlackError(
  error: unknown,
  context?: ErrorContext
): SlackMcpError {
  if (error instanceof Error && "code" in error) {
    const slackError = error as Error & {
      code: string;
      data?: { error?: string; needed?: string; retry_after?: number };
      retryAfter?: number;
    };

    const errorCode = slackError.code === ErrorCode.RateLimitedError
      ? "rate_limited"
      : slackError.data?.error ?? slackError.code;
    let message = ERROR_MESSAGES[errorCode] ?? `Slack API error: ${errorCode}`;
    if (errorCode === "missing_scope" && slackError.data?.needed) {
      message += `: ${slackError.data.needed}`;
    }

    // Add context to "not found" errors
    if (context) {
      if (errorCode === "channel_not_found" && context.channelId) {
        message = `Channel ${context.channelId} not found or not accessible`;
      } else if (errorCode === "user_not_found" && context.userId) {
        message = `User ${context.userId} not found`;
      } else if (errorCode === "thread_not_found" && context.threadTs) {
        message = `Thread ${context.threadTs} not found`;
      } else if (errorCode === "not_in_channel" && context.channelId) {
        message = `Authenticated account is not a member of channel ${context.channelId}`;
      }
    }

    const retryable = RETRYABLE_ERRORS.has(errorCode);
    const retryAfter = slackError.retryAfter ?? slackError.data?.retry_after;

    return {
      code: errorCode,
      message,
      retryable,
      ...(retryAfter !== undefined && { retryAfter }),
    };
  }

  if (error instanceof Error) {
    return {
      code: "unknown_error",
      message: error.message,
      retryable: false,
    };
  }

  return {
    code: "unknown_error",
    message: String(error),
    retryable: false,
  };
}

export function formatErrorForMcp(error: SlackMcpError): {
  content: Array<{ type: "text"; text: string }>;
  isError: true;
} {
  let text = `Error: ${error.code} - ${error.message}`;
  if (error.retryAfter !== undefined) {
    text += `. Please retry after ${error.retryAfter} seconds.`;
  }

  return {
    content: [{ type: "text", text }],
    isError: true,
  };
}
