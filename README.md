# Slack MCP Server

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server for searching Slack, reading conversations and user profiles, and sending or scheduling messages.

## Features

| Tool | Description | Auth Required |
|------|-------------|---------------|
| `list_channels` | List accessible public or private channels, DMs, and group DMs | Bot or User |
| `get_channel_history` | Retrieve message history from a specific channel | Bot or User |
| `get_thread_replies` | Get all replies in a message thread (including parent) | Bot or User |
| `list_users` | List all workspace users with pagination | Bot or User |
| `get_user_profile` | Get detailed profile information for a specific user | Bot or User |
| `search_context` | Search messages, channels, files, and users | OAuth user |
| `search_messages` | Search messages through Slack's legacy API | Browser session |
| `send_message` | Post a message or thread reply | Token with `chat:write` |
| `schedule_message` | Schedule a message or thread reply | Token with `chat:write` |
| `refresh_credentials` | Manually trigger credential refresh | Browser session |

## Installation

### Prerequisites

- Node.js 20+
- pnpm
- A Slack workspace with appropriate access

### Setup

```bash
# Clone the repository
git clone https://github.com/mynghn/slack-mcp-server.git
cd slack-mcp-server

# Install dependencies
pnpm install

# Build the project
pnpm run build
```

## Authentication

### Option 1: OAuth User Token

#### Browser sign-in on macOS

1. In [Slack app settings](https://api.slack.com/apps), create an internal app from [`slack-app-manifest.yml`](slack-app-manifest.yml). The template includes the requested user scopes, PKCE, and the redirect URL `http://localhost:43187/slack/oauth/callback`.
2. For an existing internal app, keep its current settings and add the manifest's user scopes and redirect URL under **OAuth & Permissions**. The helper requires [PKCE](https://docs.slack.dev/authentication/using-pkce/). Slack requires a support request to disable PKCE after you enable it, so use a separate app if you need to preserve the existing app's OAuth setup.
3. Copy the **Client ID** from **Basic Information**, then authorize the app in your browser.

```bash
SLACK_CLIENT_ID=123456789.987654321 pnpm auth login
```

The helper stores one OAuth user authorization in macOS Keychain. Each successful login replaces that authorization. If Slack issues an expiring token, run login again when the grant expires and restart the MCP server.

Configure your MCP client to launch the server with the saved authorization:

```bash
claude mcp add slack -- node /absolute/path/to/slack-mcp-server/build/auth.js start
```

`slack-mcp login` and `slack-mcp start` are also available when the built package is installed as a command. Managed startup uses the saved OAuth identity for this process, including when the launcher inherits a bot token.

#### Environment configuration

1. In [Slack app settings](https://api.slack.com/apps), create an internal app from [`slack-app-manifest.yml`](slack-app-manifest.yml), or add its user scopes to an existing app.
2. Install or reinstall the app in your workspace and authorize it as the Slack user who will use the server. Obtain the `authed_user.access_token` through [Slack's OAuth flow](https://docs.slack.dev/authentication/installing-with-oauth/).
3. Set `SLACK_USER_TOKEN` in the MCP server's environment. This configuration uses the OAuth token alone. If token rotation is enabled, supply the current access token and manage rotation through your OAuth integration.

```bash
export SLACK_USER_TOKEN=xoxp-your-user-access-token
pnpm start
```

Slack's [Real-time Search API](https://docs.slack.dev/apis/web-api/real-time-search-api/) is available to internal and Marketplace apps. Private-channel, DM, and group-DM search require the user's consent in Slack in addition to the app scopes. File search returns matching file metadata.

Slack determines what each tool can access from the selected token. If `SLACK_BOT_TOKEN` is also set, the server selects the bot token.

### Option 2: Bot Token

Use a standard Slack Bot User OAuth token for bot operations.

1. Create a Slack App at [api.slack.com/apps](https://api.slack.com/apps)
2. Add the following Bot Token Scopes under **OAuth & Permissions**:
   - `channels:read` - List public channels
   - `channels:history` - Read channel messages
   - `users:read` - List workspace users
   - `users.profile:read` - Read user profiles
   - `chat:write` - Send or schedule messages
3. Install the app to your workspace
4. Copy the **Bot User OAuth Token** (starts with `xoxb-`)

```bash
export SLACK_BOT_TOKEN=xoxb-your-token-here
```

### Option 3: Browser Session (Legacy)

Use a user token to enable the `search_messages` tool. This method uses browser session credentials.

> **Warning:** This authentication method uses unofficial session credentials extracted from your browser. It may violate Slack's Terms of Service. Session tokens expire and require manual re-extraction. Use at your own risk and only with workspaces where you have appropriate authorization.

#### Save an existing session in macOS Keychain

If you already have the session token and cookie value, enter them at the hidden prompts:

```bash
pnpm auth login --legacy
```

Configure your MCP client to start using that saved session:

```bash
claude mcp add slack -- node /absolute/path/to/slack-mcp-server/build/auth.js start --legacy
```

The helper stores the legacy session separately from OAuth. Keychain-managed sessions are renewed by running `pnpm auth login --legacy` with a current token and cookie, then restarting the server.

#### Environment configuration

1. Open your Slack workspace in a browser
2. Open Developer Tools (F12) → Application → Cookies
3. Find and copy the `d` cookie value (starts with `xoxd-`)
4. In the Network tab, find any API request and copy the token from the Authorization header (starts with `xoxc-`)

```bash
export SLACK_USER_TOKEN=xoxc-your-token-here
export SLACK_COOKIE_D=xoxd-your-cookie-here
```

### Browser Session Auto-Refresh

Browser session tokens expire periodically. The server can automatically refresh these credentials.

**Required for auto-refresh:**

```bash
export SLACK_USER_TOKEN=xoxc-your-token-here
export SLACK_COOKIE_D=xoxd-your-cookie-here
export SLACK_WORKSPACE=your-workspace-name  # e.g., "mycompany" from mycompany.slack.com
```

**Optional configuration:**

```bash
# Credential storage location (default: ~/.slack-mcp-server/credentials.json)
export SLACK_CREDENTIALS_PATH=/custom/path/credentials.json

# Refresh interval in days (default: 7)
export SLACK_REFRESH_INTERVAL_DAYS=7

# Enable/disable auto-refresh (default: true)
export SLACK_REFRESH_ENABLED=true
```

**How it works:**

1. On startup, credentials are loaded from storage (if available) or saved from environment variables
2. Every hour, the system checks if refresh is due based on the configured interval
3. When due, both xoxc token and d cookie are refreshed via a request to your workspace
4. New credentials are persisted to the credentials file with secure permissions (0600)
5. If refresh fails, retries occur with exponential backoff (max 3 attempts)
6. You can also manually trigger refresh using the `refresh_credentials` tool

## Usage

### Running the Server

```bash
# With bot token
SLACK_BOT_TOKEN=xoxb-... pnpm start

# With OAuth user token
SLACK_USER_TOKEN=xoxp-... pnpm start

# With browser session
SLACK_USER_TOKEN=xoxc-... SLACK_COOKIE_D=xoxd-... pnpm start
```

### Claude Code Configuration

Add this MCP server to Claude Code:

```bash
# With bot token
claude mcp add slack -e SLACK_BOT_TOKEN=xoxb-your-token-here -- \
  node /absolute/path/to/slack-mcp-server/build/index.js

# With OAuth user token
claude mcp add slack -e SLACK_USER_TOKEN=xoxp-your-user-access-token -- \
  node /absolute/path/to/slack-mcp-server/build/index.js
```

To verify the server is configured:

```bash
claude mcp list
```

## Tool Reference

### list_channels

List accessible conversations in the workspace. Each DM includes the other participant's user ID when Slack provides it.

**Parameters:**
- `types` (optional): Any of `public_channel`, `private_channel`, `im`, and `mpim` (default: public channels)
- `limit` (optional): Maximum channels to return (1-1000, default: 100)
- `cursor` (optional): Pagination cursor from previous response
- `exclude_archived` (optional): Exclude archived channels (default: true)

### get_channel_history

Retrieve message history from a specific channel.

**Parameters:**
- `channel_id` (required): Channel ID (e.g., C1234567890)
- `limit` (optional): Maximum messages to return (1-1000, default: 50)
- `cursor` (optional): Pagination cursor
- `oldest` (optional): Only messages after this timestamp
- `latest` (optional): Only messages before this timestamp

### get_thread_replies

Retrieve all replies in a message thread.

**Parameters:**
- `channel_id` (required): Channel ID containing the thread
- `thread_ts` (required): Timestamp of the parent message
- `limit` (optional): Maximum replies to return (1-1000, default: 50)
- `cursor` (optional): Pagination cursor

### list_users

List all users in the workspace.

**Parameters:**
- `limit` (optional): Maximum users to return (1-1000, default: 200)
- `cursor` (optional): Pagination cursor

### get_user_profile

Get detailed profile information for a specific user.

**Parameters:**
- `user_id` (required): User ID (e.g., U1234567890)

### search_context

Search messages, files, channels, or users with an OAuth user token.

- `query` (required) is a Slack query or a natural-language question.
- `content_types` (optional) selects from `messages`, `files`, `channels`, and `users`. The default is messages.
- `channel_types` (optional) selects from `public_channel`, `private_channel`, `im`, and `mpim`. The default is public channels.
- `sort` and `sort_dir` (optional) select score or timestamp and ascending or descending order.
- `limit` (optional) ranges from 1 to 20. Pass the returned `nextCursor` as `cursor` to fetch the next page.

### search_messages

Search for messages across all accessible channels using a browser session.

**Parameters:**

- `query` (required): Search query (supports Slack modifiers: `from:`, `in:`, `before:`, `after:`)
- `sort` (optional): Sort by `score` or `timestamp` (default: score)
- `sort_dir` (optional): Sort direction `asc` or `desc` (default: desc)
- `count` (optional): Results per page (1-100, default: 20)
- `page` (optional): Page number (default: 1)

### send_message and schedule_message

Both tools require `chat:write`. Supply `channel_id` and `text`. To reply in a thread, also supply the parent message's `thread_ts`.

- `send_message` returns the channel ID and the posted message's timestamp.
- `schedule_message` also requires `post_at`, the future send time in Unix seconds. It returns the channel ID, scheduled message ID, and send time.

### refresh_credentials

Manually refresh a browser session with `SLACK_WORKSPACE` configured.

**Parameters:** None

**Returns:**

- On success: `{ success: true, message, refreshedAt, totalRefreshes }`
- On failure: `{ success: false, error: { code, message, retryable } }`

**Error codes:**

- `REFRESH_NOT_AVAILABLE` - Browser-session refresh is unavailable
- `REFRESH_IN_PROGRESS` - Another refresh is already running
- `SESSION_REVOKED` - Credentials invalidated, manual re-auth required
- `NETWORK_ERROR` - Connectivity issue (retryable)

## Disclaimer

This project is not affiliated with Slack Technologies, LLC.

Browser-session authentication is unofficial and may not comply with Slack's Terms of Service.
