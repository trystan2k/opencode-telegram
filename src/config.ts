/**
 * Plugin configuration.
 *
 * Everything can be set from `opencode.json(c)` plugin options, and the two
 * required values also read from the environment so the token never has to be
 * committed to a config file.
 *
 * ```jsonc
 * {
 *   "plugins": [
 *     {
 *       "package": "opencode-telegram",
 *       "options": {
 *         "chatID": "123456789",
 *         "notifications": { "idle": true, "failed": true, "started": false },
 *         "forms": true,
 *         "permissions": true,
 *         "instruction": true,
 *         "autoEvents": false
 *       }
 *     }
 *   ]
 * }
 * ```
 */

export interface BridgeConfig {
  readonly token: string
  /** Pinned chat. When absent the first `/start` from a private chat pairs the bot. */
  readonly chatID?: string
  readonly notifications: {
    /** A turn finished and the session is waiting for the next input. */
    readonly idle: boolean
    /** A turn ended with an error. */
    readonly failed: boolean
    /** The session was interrupted for a reason other than the user stopping it. */
    readonly interrupted: boolean
    /** A turn started (noisy, off by default). */
    readonly started: boolean
  }
  /** Mirror `question` forms (and other session forms) to Telegram. */
  readonly forms: boolean
  /** Mirror permission prompts to Telegram. */
  readonly permissions: boolean
  /** Tell the agent it is being watched over Telegram and when to emit progress. */
  readonly instruction: boolean
  /** Derive progress events from tool calls instead of relying on the agent. */
  readonly autoEvents: boolean
  /** Long-poll timeout in seconds. */
  readonly pollTimeoutSeconds: number
  /** Bot API base. Override for a self-hosted Bot API server (and for tests). */
  readonly apiBase: string
}

type Raw = Record<string, unknown>

function bool(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value
  if (typeof value === "string") {
    if (value === "true" || value === "1" || value === "on") return true
    if (value === "false" || value === "0" || value === "off") return false
  }
  return fallback
}

function number(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function object(value: unknown): Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : {}
}

export function parseConfig(options: unknown, env: Record<string, string | undefined>): BridgeConfig {
  const raw = object(options)
  const notifications = object(raw.notifications)
  const token = String(raw.token ?? env.TELEGRAM_BOT_TOKEN ?? "").trim()
  const chatID = raw.chatID ?? env.TELEGRAM_CHAT_ID

  return {
    token,
    ...(chatID !== undefined && chatID !== null && String(chatID).trim() !== ""
      ? { chatID: String(chatID).trim() }
      : {}),
    notifications: {
      idle: bool(notifications.idle, true),
      failed: bool(notifications.failed, true),
      interrupted: bool(notifications.interrupted, true),
      started: bool(notifications.started, false),
    },
    forms: bool(raw.forms, true),
    permissions: bool(raw.permissions, true),
    instruction: bool(raw.instruction, true),
    autoEvents: bool(raw.autoEvents, false),
    pollTimeoutSeconds: number(raw.pollTimeoutSeconds, 25),
    apiBase: String(raw.apiBase ?? env.TELEGRAM_API_BASE ?? "https://api.telegram.org").replace(/\/+$/, ""),
  }
}
