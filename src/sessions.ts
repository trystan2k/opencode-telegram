import {
  answerText,
  assistantText,
  bold,
  clip,
  code,
  errorText,
  escapeHtml,
  eventLabel,
  head,
  italic,
  sessionLabel,
} from "./format.ts"
import type { Bridge, SessionInfo } from "./types.ts"
import type { InlineKeyboard, TelegramMessage } from "./telegram.ts"

/**
 * Session notifications, commands, and the "chat with the session" path.
 *
 * Every message the bot sends is registered against the session it came from,
 * so replying to any of them routes the text straight back into that session.
 */

export interface ProgressEvent {
  readonly sessionID: string
  readonly kind: string
  readonly detail?: string
}

export interface SessionBridge {
  idle(sessionID: string): Promise<void>
  started(sessionID: string): Promise<void>
  failed(sessionID: string, error: unknown): Promise<void>
  interrupted(sessionID: string, reason: string): Promise<void>
  progress(event: ProgressEvent): Promise<void>
  handleMessage(message: TelegramMessage): Promise<boolean>
  handleCallback(data: string, chatID: string): Promise<boolean>
}

const MAX_TELEGRAM_CHARS = 3_800
const MAX_SESSIONS = 8

const HELP = [
  "<b>OpenCode on Telegram</b>",
  "",
  "This bot is connected to your OpenCode server. It mirrors questions, permission prompts and session updates, and it carries your replies back.",
  "",
  "<b>Commands</b>",
  "/sessions — list recent sessions and pick one",
  "/status — show the active session",
  "/stop — interrupt the active session",
  "/new &lt;prompt&gt; — start a new session",
  "/help — this message",
  "",
  "<i>Reply to any bot message to continue that session, or just type to talk to the active one.</i>",
].join("\n")

export function createSessionBridge(bridge: Bridge): SessionBridge {
  const lastIdle = new Map<string, number>()

  const chat = (): string | undefined => bridge.state.paired?.chatID

  const send = async (text: string, sessionID?: string, keyboard?: InlineKeyboard): Promise<void> => {
    const chatID = chat()
    if (!chatID) return
    const message = await bridge.tg
      .sendMessage(chatID, clip(text, MAX_TELEGRAM_CHARS), keyboard ? { keyboard } : {})
      .catch((error: unknown) => {
        console.error("[telegram] failed to send message", error)
        return undefined
      })
    if (message && sessionID) bridge.state.route(message.message_id, sessionID)
  }

  const titleOf = async (sessionID: string): Promise<string> => {
    const info = await bridge.api.sessionGet(sessionID).catch(() => undefined)
    return sessionLabel(info?.title, sessionID)
  }

  const isChild = (info: SessionInfo | undefined): boolean => Boolean(info?.parentID)

  const listKeyboard = (sessions: readonly SessionInfo[]): InlineKeyboard =>
    sessions.map((session) => [
      {
        text: clip(sessionLabel(session.title, session.id), 60),
        callback_data: `s|${session.id}`,
      },
    ])

  const showSessions = async (): Promise<void> => {
    const sessions = await bridge.api.sessionList(20).catch(() => [] as readonly SessionInfo[])
    const roots = sessions
      .filter((session) => !isChild(session))
      .sort((a, b) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0))
      .slice(0, MAX_SESSIONS)

    if (roots.length === 0) {
      await send(`${bold("No sessions yet.")}\n\n${italic("Start one with /new <prompt>.")}`)
      return
    }

    const lines = [bold("Pick a session"), ""]
    for (const session of roots) {
      const marker = session.id === bridge.state.activeSession ? "▸ " : "• "
      const when = session.time?.updated ? new Date(session.time.updated).toLocaleTimeString() : ""
      lines.push(`${marker}${escapeHtml(sessionLabel(session.title, session.id))}${when ? ` · ${escapeHtml(when)}` : ""}`)
    }
    await send(lines.join("\n"), undefined, listKeyboard(roots))
  }

  const prompt = async (sessionID: string, text: string): Promise<void> => {
    await bridge.api.sessionPrompt(sessionID, text)
  }

  return {
    async idle(sessionID) {
      if (!bridge.config.notifications.idle) return
      const info = await bridge.api.sessionGet(sessionID).catch(() => undefined)
      if (!info || isChild(info)) return

      const idleAt = info.time?.idle
      if (idleAt !== undefined && lastIdle.get(sessionID) === idleAt) return
      if (idleAt !== undefined) lastIdle.set(sessionID, idleAt)

      const context = await bridge.api.sessionContext(sessionID).catch(() => [] as readonly unknown[])
      let summary = ""
      for (let index = context.length - 1; index >= 0; index -= 1) {
        summary = assistantText(context[index])
        if (summary) break
      }

      const lines = [
        `${bold("⏸ Waiting for you")}`,
        italic(sessionLabel(info.title, sessionID)),
        "",
        summary ? escapeHtml(head(clip(summary, 3_200), 24)) : italic("The session finished its turn."),
        "",
        italic("Reply to this message to continue the session."),
      ]
      await send(lines.join("\n"), sessionID)
    },

    async started(sessionID) {
      if (!bridge.config.notifications.started) return
      const info = await bridge.api.sessionGet(sessionID).catch(() => undefined)
      if (!info || isChild(info)) return
      await send(`${bold("▶️ Working")}\n${italic(sessionLabel(info.title, sessionID))}`, sessionID)
    },

    async failed(sessionID, error) {
      if (!bridge.config.notifications.failed) return
      const info = await bridge.api.sessionGet(sessionID).catch(() => undefined)
      if (info && isChild(info)) return
      const title = sessionLabel(info?.title, sessionID)
      await send(
        [`${bold("❌ Session failed")}`, italic(title), "", code(clip(errorText(error), 3_000)), "", italic("Reply to try a different approach.")].join("\n"),
        sessionID,
      )
    },

    async interrupted(sessionID, reason) {
      if (!bridge.config.notifications.interrupted) return
      if (reason === "user" || reason === "superseded") return
      const title = await titleOf(sessionID)
      await send(
        [`${bold("⏹ Session interrupted")}`, italic(title), "", escapeHtml(`Reason: ${reason}`), "", italic("Reply to continue.")].join("\n"),
        sessionID,
      )
    },

    async progress(event) {
      const title = await titleOf(event.sessionID)
      const detail = event.detail?.trim()
      const lines = [bold(eventLabel(event.kind)), italic(title)]
      if (detail) {
        lines.push("")
        lines.push(escapeHtml(clip(detail, 3_000)))
      }
      await send(lines.join("\n"), event.sessionID)
    },

    async handleMessage(message) {
      if (message.chat.type !== "private") return true
      const text = message.text?.trim()
      if (!text) return true
      const chatID = String(message.chat.id)
      const pairing = bridge.state.paired

      if (!pairing) {
        if (text.startsWith("/start")) {
          await bridge.state.pair({ chatID, userID: message.from?.id ?? 0, at: Date.now() })
          await send(`${bold("Paired.")}\n\n${HELP}`)
          return true
        }
        await send(`${bold("Not paired yet.")}\n\nSend /start to connect this chat to OpenCode.`)
        return true
      }

      if (pairing.chatID !== chatID) return true
      if (message.from && pairing.userID !== 0 && message.from.id !== pairing.userID) {
        await send("This bot is paired with another Telegram account.")
        return true
      }

      if (text.startsWith("/")) {
        const [command, ...rest] = text.split(/\s+/)
        const argument = rest.join(" ").trim()

        switch (command) {
          case "/start":
          case "/help":
            await send(HELP)
            return true

          case "/sessions":
          case "/use":
            await showSessions()
            return true

          case "/status": {
            const active = bridge.state.activeSession
            if (!active) {
              await send(`${bold("No active session.")}\n\n${italic("Use /sessions to pick one.")}`)
              return true
            }
            const info = await bridge.api.sessionGet(active).catch(() => undefined)
            await send(
              [
                bold("Active session"),
                escapeHtml(sessionLabel(info?.title, active)),
                "",
                `${bold("id")} ${code(active)}`,
                `${bold("outcome")} ${escapeHtml(info?.outcome ?? "running")}`,
              ].join("\n"),
              active,
            )
            return true
          }

          case "/stop": {
            const active = bridge.state.activeSession
            if (!active) {
              await send(`${bold("No active session.")}`)
              return true
            }
            await bridge.api.sessionInterrupt(active).catch(() => undefined)
            await send(`${bold("⏹ Interrupted")}\n${italic(await titleOf(active))}`, active)
            return true
          }

          case "/new": {
            if (!argument) {
              await send(`${bold("Usage:")} /new &lt;prompt&gt;`)
              return true
            }
            const created = await bridge.api.sessionCreate(argument)
            await bridge.state.setActive(created.id)
            await send(`${bold("▶️ Session started")}\n${italic(sessionLabel(created.title, created.id))}`, created.id)
            return true
          }

          default:
            await send(`${bold("Unknown command.")}\n\n${HELP}`)
            return true
        }
      }

      const replyTo = message.reply_to_message?.message_id
      const target = bridge.state.sessionFor(replyTo) ?? bridge.state.activeSession
      if (!target) {
        await send(`${bold("No session selected.")}\n\n${italic("Use /sessions to pick one.")}`)
        await showSessions()
        return true
      }

      try {
        await prompt(target, text)
      } catch (error) {
        await send(
          `${bold("⚠️ Could not reach the session")}\n${escapeHtml(errorText(error))}\n\n${italic("Use /sessions to pick another.")}`,
          target,
        )
        return true
      }

      await bridge.state.setActive(target)
      await bridge.tg
        .sendMessage(chatID, `📨 ${italic(`Sent to ${sessionLabel((await bridge.api.sessionGet(target).catch(() => undefined))?.title, target)}`)}`)
        .catch(() => undefined)
      return true
    },

    async handleCallback(data, chatID) {
      if (!data.startsWith("s|")) return false
      const pairing = bridge.state.paired
      if (!pairing || pairing.chatID !== chatID) return false
      const sessionID = data.slice(2)
      if (!sessionID) return false

      await bridge.state.setActive(sessionID)
      const info = await bridge.api.sessionGet(sessionID).catch(() => undefined)
      await send(
        `${bold("Active session set")}\n${italic(sessionLabel(info?.title, sessionID))}\n\n${italic("Type a message to continue it.")}`,
        sessionID,
      )
      return true
    },
  }
}
