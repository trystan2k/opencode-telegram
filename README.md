# opencode-telegram

A Telegram bridge for [OpenCode](https://opencode.ai). It lets you keep an eye on a
session from your phone, answer the questions the agent asks, approve permission
prompts, and reply when a turn finishes — without leaving the chat.

- **Questions are answerable from Telegram.** The built-in `question` tool (and any
  other session form) is mirrored as a small wizard with inline buttons. Tapping an
  option submits the answer through the same API the TUI uses, so the session keeps
  running. Whichever client answers first wins; the other one settles.
- **Permission prompts are mirrored.** Allow once, always allow (when the request can
  be saved), reject, or reject with a reason.
- **Stop and failure notifications.** When a turn ends, fails, or is interrupted, the
  bot sends the last assistant message and you can reply to it to continue.
- **Progress events.** The agent can call the `telegram_event` tool to report
  milestones (plan ready, implementation started/finished, tests started/finished,
  …). `autoEvents` can also derive a few of these from tool calls.

## Setup

You need two values: a **bot token** and a **chat ID**. The token authenticates the
plugin; the chat ID tells it where to send messages.

### 1. Create the bot and get the token

1. Open Telegram and start a chat with [@BotFather](https://t.me/BotFather).
2. Send `/newbot`.
3. Give it a display name (anything, e.g. `My OpenCode`).
4. Give it a username — it must be unique and end in `bot` (e.g. `trystan_opencode_bot`).
5. BotFather replies with a token like:

```
123456789:AAH4xYz...long-string...
```

That whole string is the token. Treat it like a password: anyone with it controls the
bot. If it ever leaks, send `/revoke` to BotFather and use the new one. Useful
BotFather commands: `/mybots` → pick the bot → *API Token*, `/setdescription`,
`/setcommands`, `/deletebot`.

### 2. Get the chat ID

A bot cannot message you first — open a chat with it and send something. Then pick one
of these:

**Option A — let the plugin pair itself (easiest).** Skip `chatID` and configure only
the token. Start OpenCode with the plugin, then send `/start` to your bot. The bridge
pairs with the first private chat that says `/start` and replies `Paired.` It
remembers the chat in storage from then on.

**Option B — ask another bot.** Message [@userinfobot](https://t.me/userinfobot) (or
`@RawDataBot`). It replies with your numeric id, e.g. `123456789`. That is your
`chatID`.

**Option C — read it from the Bot API.** Send any message to your bot, then:

```sh
curl -s "https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates" | python3 -m json.tool
```

Look for `result[].message.chat.id`.

> ⚠️ Do this **before** enabling the plugin, or while OpenCode is stopped. The bridge
> holds a `getUpdates` long-poll; a second poller causes a 409 conflict, and whichever
> call wins may consume the update. If the bridge is already running, use Option A or B.

### 3. Configure the plugin

Recommended — token in the environment, chat pinned in the config:

```sh
export TELEGRAM_BOT_TOKEN="123456789:AAH4xYz..."
```

```jsonc
{
  "plugins": [
    {
      "package": "opencode-telegram",
      "options": {
        "chatID": "123456789"
      }
    }
  ]
}
```

Or everything in the config (only if the file is private and not committed):

```jsonc
{
  "plugins": [
    {
      "package": "opencode-telegram",
      "options": {
        "token": "123456789:AAH4xYz...",
        "chatID": "123456789"
      }
    }
  ]
}
```

For a local checkout, point `package` at the directory instead:

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-telegram",
      "options": { "chatID": "123456789" }
    }
  ]
}
```

`chatID` is a number, but store it as a string (`"123456789"`) — that is what the
plugin expects.

### 4. Sanity check

Verify the token without starting OpenCode:

```sh
curl -s "https://api.telegram.org/bot<YOUR_TOKEN>/getMe"
```

Expected: `{"ok":true,"result":{...,"username":"your_bot",...}}`. A `401 Unauthorized`
means the token is wrong or was revoked.

Then start OpenCode, send `/start` (or any message) to the bot, and you should get the
help text. A finished turn produces `⏸ Waiting for you`.

> The bridge handles **private chats only** — it ignores groups and channels. If you
> change bots, update the token; the old pairing is keyed to the old token, so pair
> again with `/start`.

## Configuration

All options are optional except the token (option or environment). Booleans accept
`true`/`false` as well as `"true"`/`"false"`, `"1"`/`"0"`, and `"on"`/`"off"`.

| Option | Environment | Default | Meaning |
| --- | --- | --- | --- |
| `token` | `TELEGRAM_BOT_TOKEN` | — | Bot token from BotFather. Required. |
| `chatID` | `TELEGRAM_CHAT_ID` | — | Pin the bridge to one chat. Without it, the first `/start` pairs the bot. |
| `notifications.idle` | — | `true` | Announce a finished turn and wait for a reply. |
| `notifications.failed` | — | `true` | Announce a failed execution with the error. |
| `notifications.interrupted` | — | `true` | Announce interruptions other than `/stop` or a superseded turn. |
| `notifications.started` | — | `false` | Announce when a turn starts (noisy). |
| `forms` | — | `true` | Mirror `question` forms and other session forms. |
| `permissions` | — | `true` | Mirror permission prompts. |
| `instruction` | — | `true` | Tell the agent it is followed over Telegram and when to emit progress. |
| `autoEvents` | — | `false` | Derive `plan.created` and test events from tool calls. |
| `pollTimeoutSeconds` | — | `25` | Long-poll timeout for `getUpdates`. |
| `apiBase` | `TELEGRAM_API_BASE` | `https://api.telegram.org` | Bot API base, for a self-hosted Bot API server or tests. |

## Commands

| Command | What it does |
| --- | --- |
| `/start` | Pair the chat (when no `chatID` is configured) and show help. |
| `/help` | How the bridge works. |
| `/sessions` | List recent root sessions and pick one with a button. |
| `/status` | Show the active session, its id and outcome. |
| `/stop` | Interrupt the active session. |
| `/new <prompt>` | Create a session and send it the prompt. |

Replying to any bot message routes the text to the session that message belongs to.
A plain message goes to the active session (`/sessions` changes it).

## Progress events

The agent gets a `telegram_event` tool with these kinds:

`plan.created`, `plan.approved`, `implementation.started`,
`implementation.finished`, `tests.started`, `tests.finished`, `tests.failed`,
`review.started`, `review.finished`, `commit.created`, `blocked`, `custom`.

Each event can carry a short `detail`. With `autoEvents` enabled, `todowrite`/`plan`
tool calls emit `plan.created`, and shell commands that look like test runs emit
`tests.started` / `tests.finished` / `tests.failed`.

## How it works

The plugin subscribes to `form.created`, `form.replied`, `form.cancelled`,
`permission.asked`, `permission.replied`, `session.idle`,
`session.execution.started`, `session.execution.succeeded`,
`session.execution.failed`, and `session.execution.interrupted`. Forms and
permissions are answered through the OpenCode client, so the session does not care
which client answered.

One bot token can only have one long-poll loop. The plugin claims ownership through a
process-wide registry, so when several OpenCode locations load it, only one polls the
bot; the others retry every 15 seconds and take over if the owner goes away. The same
chat is never paired twice.

## Known limitations

- **Form replies need the background service.** The plugin context does not expose
  session forms, so the bridge discovers the running OpenCode service with
  `Service.discover()`. If it cannot, questions still appear in Telegram but the
  answer has to be given in the OpenCode client.
- **One bot token per OpenCode server.** Two OpenCode servers polling the same token
  will fight over `getUpdates` (Telegram returns 409). Use a different bot per server.
- **HTML parse mode.** Messages are sent with `parse_mode: "HTML"`; text from the
  session is escaped, but very unusual content may still be rejected by Telegram.
- **Non-interactive runs end immediately.** `opencode run` cancels a pending
  `question` form as soon as the turn ends, so forms are only useful in an
  interactive session.

## Development

```sh
npm install
npm run check   # tsc --noEmit
npm test        # node --test test/*.test.ts
```
