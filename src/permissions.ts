import { bold, clip, code, escapeHtml, italic, sessionLabel } from "./format.ts"
import type { Bridge } from "./types.ts"
import type { InlineButton, InlineKeyboard } from "./telegram.ts"

/**
 * Mirrors permission prompts to Telegram and answers them through the same
 * permission API the TUI uses.
 */

export interface PermissionRequest {
  readonly id: string
  readonly sessionID: string
  readonly action: string
  readonly resources: readonly string[]
  readonly save?: readonly string[]
  readonly metadata?: Record<string, unknown>
  readonly message?: string
}

interface Pending {
  readonly request: PermissionRequest
  readonly chatID: string
  messageID?: number
  awaitingReason?: boolean
}

export interface PermissionBridge {
  asked(request: PermissionRequest): Promise<void>
  handleCallback(data: string, chatID: string): Promise<boolean>
  handleText(chatID: string, text: string): Promise<boolean>
  replied(requestID: string, reply: string): Promise<void>
}

const MAX_TELEGRAM_CHARS = 3_600

export function createPermissionBridge(bridge: Bridge): PermissionBridge {
  const pending = new Map<string, Pending>()

  const textFor = (request: PermissionRequest, title: string): string => {
    const lines = [
      `${bold("🔐 Permission requested")}`,
      italic(title),
      "",
      `${bold(request.action)}`,
    ]

    const resources = request.resources.slice(0, 6)
    for (const resource of resources) lines.push(code(clip(resource, 200)))
    if (request.resources.length > resources.length) {
      lines.push(italic(`…and ${request.resources.length - resources.length} more`))
    }

    if (request.message) {
      lines.push("")
      lines.push(escapeHtml(request.message))
    }

    return clip(lines.join("\n"), MAX_TELEGRAM_CHARS)
  }

  const keyboardFor = (request: PermissionRequest): InlineKeyboard => {
    const allow: InlineButton[] = [
      { text: "✅ Allow once", callback_data: `p|${request.id}|once` },
    ]
    if (request.save && request.save.length > 0) {
      allow.push({ text: "♾ Always allow", callback_data: `p|${request.id}|always` })
    }
    return [
      allow,
      [{ text: "⛔ Reject", callback_data: `p|${request.id}|reject` }],
      [{ text: "✍️ Reject with a reason", callback_data: `r|${request.id}` }],
    ]
  }

  const settle = async (entry: Pending, text: string): Promise<void> => {
    if (entry.messageID === undefined) return
    await bridge.tg
      .editMessage(entry.chatID, entry.messageID, clip(text, MAX_TELEGRAM_CHARS), [])
      .catch(() => undefined)
  }

  const respond = async (
    entry: Pending,
    decision: "once" | "always" | "reject",
    message?: string,
  ): Promise<void> => {
    pending.delete(entry.request.id)
    try {
      await bridge.api.permissionReply(entry.request.sessionID, entry.request.id, decision, message)
      const label =
        decision === "once" ? "✅ Allowed once" : decision === "always" ? "♾ Always allowed" : "⛔ Rejected"
      await settle(entry, `${bold(label)}\n${code(clip(entry.request.action, 120))}${message ? `\n${escapeHtml(message)}` : ""}`)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      await settle(entry, `⚠️ ${bold("Could not answer the permission request")}\n${escapeHtml(reason)}`)
    }
  }

  return {
    async asked(request) {
      const chatID = bridge.state.paired?.chatID
      if (!chatID) return

      const entry: Pending = { request, chatID }
      pending.set(request.id, entry)

      const info = await bridge.api.sessionGet(request.sessionID).catch(() => undefined)
      const title = sessionLabel(info?.title, request.sessionID)

      const message = await bridge.tg
        .sendMessage(chatID, textFor(request, title), { keyboard: keyboardFor(request) })
        .catch((error: unknown) => {
          console.error("[telegram] failed to send permission request", error)
          return undefined
        })
      if (message) entry.messageID = message.message_id
    },

    async handleCallback(data, chatID) {
      const [action, requestID, decision] = data.split("|")
      if (!action || !requestID) return false
      const entry = pending.get(requestID)
      if (!entry || entry.chatID !== chatID) return false

      if (action === "r") {
        entry.awaitingReason = true
        await settle(entry, `${bold("✍️ Send the reason for rejecting this request.")}`)
        return true
      }

      if (action !== "p" || !decision) return false
      if (decision !== "once" && decision !== "always" && decision !== "reject") return false
      await respond(entry, decision)
      return true
    },

    async handleText(chatID, text) {
      const entry = [...pending.values()].find((candidate) => candidate.chatID === chatID && candidate.awaitingReason)
      if (!entry) return false
      await respond(entry, "reject", text.trim())
      return true
    },

    async replied(requestID, reply) {
      const entry = pending.get(requestID)
      if (!entry) return
      pending.delete(requestID)
      const label =
        reply === "once" ? "✅ Allowed once" : reply === "always" ? "♾ Always allowed" : "⛔ Rejected"
      await settle(entry, `${bold(`${label} in OpenCode`)}\n${code(clip(entry.request.action, 120))}`)
    },
  }
}
