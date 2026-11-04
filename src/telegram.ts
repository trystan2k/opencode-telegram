/**
 * A very small Telegram Bot API client plus the single long-poll loop shared by
 * every plugin instance in this OpenCode server process.
 *
 * There is deliberately no SDK dependency: the surface we need is tiny, and a
 * plugin should not pull a framework into the server just to send messages.
 */

export interface TelegramUser {
  readonly id: number
  readonly is_bot: boolean
  readonly first_name: string
  readonly username?: string
}

export interface TelegramChat {
  readonly id: number
  readonly type: "private" | "group" | "supergroup" | "channel"
  readonly title?: string
}

export interface TelegramMessage {
  readonly message_id: number
  readonly date: number
  readonly chat: TelegramChat
  readonly from?: TelegramUser
  readonly text?: string
  readonly reply_to_message?: TelegramMessage
}

export interface TelegramCallbackQuery {
  readonly id: string
  readonly from: TelegramUser
  readonly message?: TelegramMessage
  readonly data?: string
}

export interface TelegramUpdate {
  readonly update_id: number
  readonly message?: TelegramMessage
  readonly callback_query?: TelegramCallbackQuery
}

export interface InlineButton {
  readonly text: string
  readonly callback_data?: string
  readonly url?: string
}

export type InlineKeyboard = ReadonlyArray<ReadonlyArray<InlineButton>>

export class TelegramError extends Error {
  readonly code: number | undefined
  readonly retryAfter: number | undefined

  constructor(message: string, code?: number, retryAfter?: number) {
    super(message)
    this.name = "TelegramError"
    this.code = code
    this.retryAfter = retryAfter
  }
}

const endpoint = (token: string, base: string) => `${base}/bot${token}`

export class Telegram {
  constructor(
    readonly token: string,
    readonly base = "https://api.telegram.org",
  ) {}

  async call<T>(method: string, body: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${endpoint(this.token, this.base)}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    })

    const payload = (await response.json().catch(() => undefined)) as
      | { ok?: boolean; result?: unknown; description?: string; error_code?: number; parameters?: { retry_after?: number } }
      | undefined

    if (!payload || payload.ok !== true) {
      throw new TelegramError(
        payload?.description ?? `Telegram ${method} failed with HTTP ${response.status}`,
        payload?.error_code ?? response.status,
        payload?.parameters?.retry_after,
      )
    }

    return payload.result as T
  }

  getMe(signal?: AbortSignal): Promise<TelegramUser> {
    return this.call<TelegramUser>("getMe", {}, signal)
  }

  sendMessage(
    chatID: string | number,
    text: string,
    options: { keyboard?: InlineKeyboard; disablePreview?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<TelegramMessage> {
    return this.call<TelegramMessage>(
      "sendMessage",
      {
        chat_id: chatID,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: options.disablePreview ?? true },
        ...(options.keyboard ? { reply_markup: { inline_keyboard: options.keyboard } } : {}),
      },
      signal,
    )
  }

  editMessage(
    chatID: string | number,
    messageID: number,
    text: string,
    keyboard: InlineKeyboard = [],
    signal?: AbortSignal,
  ): Promise<void> {
    return this.call<void>(
      "editMessageText",
      {
        chat_id: chatID,
        message_id: messageID,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: keyboard },
      },
      signal,
    ).catch((error: unknown) => {
      // "message is not modified" is harmless and happens when a form settles
      // twice (Telegram answered first, then the TUI).
      if (error instanceof TelegramError && /not modified/i.test(error.message)) return
      throw error
    })
  }

  answerCallback(queryID: string, text?: string, signal?: AbortSignal): Promise<void> {
    return this.call<void>(
      "answerCallbackQuery",
      { callback_query_id: queryID, ...(text ? { text } : {}) },
      signal,
    )
  }

  setMyCommands(signal?: AbortSignal): Promise<void> {
    return this.call<void>(
      "setMyCommands",
      {
        commands: [
          { command: "sessions", description: "List sessions and pick one" },
          { command: "status", description: "Show the active session" },
          { command: "stop", description: "Interrupt the active session" },
          { command: "new", description: "Start a new session: /new <prompt>" },
          { command: "help", description: "How this bridge works" },
        ],
      },
      signal,
    )
  }
}

/* -------------------------------------------------------------------------- */
/* Shared long poll                                                           */
/* -------------------------------------------------------------------------- */

/** A handler returns `true` when it consumed the update. */
export type UpdateHandler = (update: TelegramUpdate) => boolean | Promise<boolean>

interface PollerState {
  readonly handlers: Set<UpdateHandler>
  running: boolean
  controller?: AbortController
  offset: number
}

const REGISTRY = Symbol.for("opencode-telegram.pollers.v1")

function pollers(): Map<string, PollerState> {
  const scope = globalThis as unknown as Record<symbol, Map<string, PollerState> | undefined>
  const existing = scope[REGISTRY]
  if (existing) return existing
  const created = new Map<string, PollerState>()
  scope[REGISTRY] = created
  return created
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function run(token: string, state: PollerState, timeoutSeconds: number, base: string): Promise<void> {
  const api = new Telegram(token, base)
  state.running = true
  state.controller = new AbortController()
  const signal = state.controller.signal

  while (state.running) {
    try {
      const updates = await api.call<TelegramUpdate[]>(
        "getUpdates",
        {
          offset: state.offset,
          timeout: timeoutSeconds,
          allowed_updates: ["message", "callback_query"],
        },
        signal,
      )

      for (const update of updates) {
        state.offset = update.update_id + 1
        for (const handler of [...state.handlers]) {
          try {
            const consumed = await handler(update)
            if (consumed) break
          } catch (error) {
            console.error("[telegram] update handler failed", error)
          }
        }
      }
    } catch (error) {
      if (!state.running || signal.aborted) break
      const telegramError = error instanceof TelegramError ? error : undefined
      if (telegramError?.code === 409) {
        // Another poller (or another OpenCode server) owns this bot token.
        console.error("[telegram] getUpdates conflict: another process is polling this bot token")
        await sleep(5_000)
      } else if (telegramError?.code === 429) {
        await sleep((telegramError.retryAfter ?? 3) * 1_000)
      } else if (!(error instanceof Error) || error.name !== "AbortError") {
        console.error("[telegram] getUpdates failed", error)
        await sleep(1_500)
      }
    }
  }
}

/**
 * Subscribe to a bot token's updates. The first subscriber starts the poll
 * loop; the last one to leave stops it. Every plugin instance in the process
 * shares the loop, which keeps Telegram from rejecting concurrent pollers.
 */
export function subscribeUpdates(
  token: string,
  handler: UpdateHandler,
  timeoutSeconds = 25,
  base = "https://api.telegram.org",
): () => void {
  const registry = pollers()
  let state = registry.get(token)
  if (!state) {
    state = { handlers: new Set(), running: false, offset: 0 }
    registry.set(token, state)
  }

  state.handlers.add(handler)
  if (!state.running) void run(token, state, timeoutSeconds, base)

  return () => {
    const current = registry.get(token)
    if (!current) return
    current.handlers.delete(handler)
    if (current.handlers.size > 0) return
    current.running = false
    current.controller?.abort()
    registry.delete(token)
  }
}
