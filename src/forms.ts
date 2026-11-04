import { answerText, bold, clip, escapeHtml, italic, sessionLabel } from "./format.ts"
import type { Bridge } from "./types.ts"
import type { InlineKeyboard } from "./telegram.ts"

/**
 * Mirrors OpenCode session forms to Telegram.
 *
 * The built-in `question` tool is implemented as a form with one field per
 * question (`q0`, `q1`, …), so this is what makes "the agent asks me something
 * and I answer from my phone" work without changing the agent at all. Other
 * forms (for example an integration asking for an API key) go through the same
 * path.
 */

interface Option {
  readonly value: string
  readonly label: string
  readonly description?: string
}

interface Condition {
  readonly key: string
  readonly op: "eq" | "neq"
  readonly value: unknown
}

interface Field {
  readonly key: string
  readonly type: "string" | "number" | "integer" | "boolean" | "multiselect" | "external"
  readonly title?: string
  readonly description?: string
  readonly required?: boolean
  readonly hidden?: boolean
  readonly when?: readonly Condition[]
  readonly options?: readonly Option[]
  readonly custom?: boolean
  readonly default?: unknown
  readonly placeholder?: string
  readonly minItems?: number
  readonly maxItems?: number
  readonly url?: string
}

export interface FormInfo {
  readonly id: string
  readonly sessionID: string
  readonly title: string
  readonly fields: readonly Field[]
  readonly metadata?: Record<string, unknown>
}

interface Wizard {
  readonly form: FormInfo
  readonly chatID: string
  step: number
  readonly answers: Record<string, unknown>
  selected: string[]
  awaiting?: Field
  messageID?: number
}

const MAX_TELEGRAM_CHARS = 3_600

export interface FormBridge {
  start(form: FormInfo): Promise<void>
  handleCallback(data: string, chatID: string): Promise<boolean>
  handleText(chatID: string, text: string): Promise<boolean>
  settled(formID: string, answer?: Record<string, unknown>): Promise<void>
  cancelled(formID: string): Promise<void>
}

export function createFormBridge(bridge: Bridge): FormBridge {
  const wizards = new Map<string, Wizard>()

  const sessionTitle = async (sessionID: string): Promise<string> => {
    const info = await bridge.api.sessionGet(sessionID).catch(() => undefined)
    return sessionLabel(info?.title, sessionID)
  }

  const visible = (wizard: Wizard): Field[] =>
    wizard.form.fields.filter((field) => {
      if (field.hidden) return false
      if (!field.when || field.when.length === 0) return true
      return field.when.every((condition) => {
        const current = wizard.answers[condition.key]
        const matches = Array.isArray(current)
          ? current.includes(String(condition.value))
          : current === condition.value
        return condition.op === "eq" ? matches : !matches
      })
    })

  const total = (wizard: Wizard): number => visible(wizard).length

  const fieldByKey = (wizard: Wizard, key: string): Field | undefined =>
    wizard.form.fields.find((field) => field.key === key)

  const keyboardFor = (wizard: Wizard, field: Field): InlineKeyboard => {
    const rows: InlineKeyboard[number][] = []
    const id = wizard.form.id

    if (field.type === "boolean") {
      rows.push([
        { text: "✅ Yes", callback_data: `q|${id}|${field.key}|1` },
        { text: "❌ No", callback_data: `q|${id}|${field.key}|0` },
      ])
    } else if (field.type === "external") {
      rows.push([{ text: "🔗 Open link", url: field.url ?? "https://opencode.ai" }])
      rows.push([{ text: "✅ I finished", callback_data: `e|${id}|${field.key}` }])
    } else if (field.type === "multiselect") {
      for (const [index, option] of (field.options ?? []).entries()) {
        const on = wizard.selected.includes(option.value)
        rows.push([
          {
            text: `${on ? "☑" : "☐"} ${clip(option.label, 40)}`,
            callback_data: `t|${id}|${field.key}|${index}`,
          },
        ])
      }
      rows.push([{ text: "✅ Done", callback_data: `d|${id}|${field.key}` }])
    } else if (field.options && field.options.length > 0) {
      for (const [index, option] of field.options.entries()) {
        rows.push([
          {
            text: `${index + 1}. ${clip(option.label, 40)}`,
            callback_data: `q|${id}|${field.key}|${index}`,
          },
        ])
      }
      if (field.custom) rows.push([{ text: "✏️ Type my own answer", callback_data: `x|${id}|${field.key}` }])
    } else {
      if (field.custom !== false) rows.push([{ text: "✏️ Type my answer", callback_data: `x|${id}|${field.key}` }])
    }

    if (!field.required) rows.push([{ text: "⏭ Skip", callback_data: `k|${id}|${field.key}` }])
    rows.push([{ text: "✖️ Cancel", callback_data: `c|${id}` }])
    return rows
  }

  const textFor = (wizard: Wizard, field: Field): string => {
    const position = `${wizard.step + 1}/${total(wizard)}`
    const title = field.title ?? field.key
    const lines = [
      `${bold(`📝 ${wizard.form.title}`)}`,
      italic(`${position} · ${title}`),
      "",
      escapeHtml(field.description ?? title),
    ]

    if (field.options && field.options.length > 0) {
      lines.push("")
      for (const [index, option] of field.options.entries()) {
        lines.push(`${index + 1}. ${escapeHtml(option.label)}${option.description ? ` — ${escapeHtml(option.description)}` : ""}`)
      }
      lines.push("")
      lines.push(italic("Tap an option or reply with its number."))
    } else if (field.type === "boolean") {
      lines.push("")
      lines.push(italic("Reply yes or no."))
    } else if (field.type !== "external") {
      lines.push("")
      lines.push(italic(field.placeholder ? `Reply with your answer (${field.placeholder}).` : "Reply with your answer."))
    }

    if (field.default !== undefined && field.type !== "boolean") {
      lines.push(italic(`Default: ${answerText(field.default)}`))
    }

    return clip(lines.join("\n"), MAX_TELEGRAM_CHARS)
  }

  const settleMessage = async (wizard: Wizard, text: string): Promise<void> => {
    if (wizard.messageID === undefined) return
    await bridge.tg
      .editMessage(wizard.chatID, wizard.messageID, clip(text, MAX_TELEGRAM_CHARS), [])
      .catch(() => undefined)
  }

  const coerce = (field: Field, raw: string): unknown => {
    const text = raw.trim()
    if (field.type === "number" || field.type === "integer") {
      const value = Number(text)
      return Number.isFinite(value) ? value : text
    }
    if (field.type === "boolean") {
      if (/^(y|yes|true|1|✅)$/i.test(text)) return true
      if (/^(n|no|false|0|❌)$/i.test(text)) return false
      return undefined
    }
    return text
  }

  const submit = async (wizard: Wizard): Promise<void> => {
    wizards.delete(wizard.form.id)
    const answer: Record<string, unknown> = {}
    for (const field of wizard.form.fields) {
      const value = wizard.answers[field.key]
      if (value === undefined) continue
      answer[field.key] = value
    }

    try {
      await bridge.api.formReply(wizard.form.sessionID, wizard.form.id, answer)
      const summary = wizard.form.fields
        .filter((field) => answer[field.key] !== undefined)
        .map((field) => `${escapeHtml(field.title ?? field.key)}: ${escapeHtml(answerText(answer[field.key]))}`)
        .join("\n")
      await settleMessage(wizard, `✅ ${bold("Answer sent")}\n\n${summary}`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await settleMessage(
        wizard,
        `⚠️ ${bold("Could not send the answer")}\n${escapeHtml(message)}\n\n${italic("Answer this one in the OpenCode client.")}`,
      )
    }
  }

  const sendStep = async (wizard: Wizard): Promise<void> => {
    const fields = visible(wizard)
    if (wizard.step >= fields.length) {
      await submit(wizard)
      return
    }

    const field = fields[wizard.step]!
    wizard.selected = []
    const message = await bridge.tg
      .sendMessage(wizard.chatID, textFor(wizard, field), { keyboard: keyboardFor(wizard, field) })
      .catch((error: unknown) => {
        console.error("[telegram] failed to send form step", error)
        return undefined
      })
    if (message) wizard.messageID = message.message_id
  }

  const advance = async (wizard: Wizard, field: Field, value: unknown): Promise<void> => {
    const display = value === undefined ? "(skipped)" : answerText(value)
    await settleMessage(wizard, `✅ ${bold(field.title ?? field.key)}\n${escapeHtml(display)}`)
    if (value !== undefined) wizard.answers[field.key] = value
    wizard.step += 1
    await sendStep(wizard)
  }

  const current = (wizard: Wizard): Field | undefined => visible(wizard)[wizard.step]

  return {
    async start(form) {
      const chatID = bridge.state.paired?.chatID
      if (!chatID) return
      if (wizards.has(form.id)) return

      const wizard: Wizard = { form, chatID, step: 0, answers: {}, selected: [] }
      wizards.set(form.id, wizard)

      // Hidden fields never reach the user; fold their defaults in up front.
      for (const field of form.fields) {
        if (field.hidden && field.default !== undefined) wizard.answers[field.key] = field.default
      }

      const title = await sessionTitle(form.sessionID)
      await bridge.tg
        .sendMessage(chatID, `🔔 ${bold("OpenCode needs an answer")}\n${italic(title)}`)
        .catch(() => undefined)
      await sendStep(wizard)
    },

    async handleCallback(data, chatID) {
      const [action, formID, key, rawIndex] = data.split("|")
      if (!action || !formID) return false
      const wizard = wizards.get(formID)
      if (!wizard || wizard.chatID !== chatID) return false

      if (action === "c") {
        wizards.delete(formID)
        await bridge.api.formCancel(wizard.form.sessionID, formID, "Cancelled from Telegram")
        await settleMessage(wizard, `🚫 ${bold("Question cancelled")}`)
        return true
      }

      const field = key ? fieldByKey(wizard, key) : undefined
      if (!field) return false

      if (action === "q") {
        const index = Number(rawIndex)
        if (field.type === "boolean") {
          await advance(wizard, field, index === 1)
          return true
        }
        const option = field.options?.[index]
        if (!option) return false
        await advance(wizard, field, option.value)
        return true
      }

      if (action === "x") {
        wizard.awaiting = field
        await settleMessage(
          wizard,
          `${bold(field.title ?? field.key)}\n\n${italic("Send your answer as a message.")}`,
        )
        return true
      }

      if (action === "k") {
        await advance(wizard, field, undefined)
        return true
      }

      if (action === "t") {
        const option = field.options?.[Number(rawIndex)]
        if (!option) return false
        if (wizard.selected.includes(option.value)) {
          wizard.selected = wizard.selected.filter((value) => value !== option.value)
        } else {
          wizard.selected = [...wizard.selected, option.value]
        }
        if (wizard.messageID !== undefined) {
          await bridge.tg
            .editMessage(wizard.chatID, wizard.messageID, textFor(wizard, field), keyboardFor(wizard, field))
            .catch(() => undefined)
        }
        return true
      }

      if (action === "d") {
        await advance(wizard, field, wizard.selected.length > 0 ? wizard.selected : undefined)
        return true
      }

      if (action === "e") {
        await advance(wizard, field, true)
        return true
      }

      return false
    },

    async handleText(chatID, text) {
      const wizard = [...wizards.values()].find((candidate) => candidate.chatID === chatID)
      if (!wizard) return false

      const field = wizard.awaiting ?? current(wizard)
      if (!field) return false

      if (wizard.awaiting) {
        wizard.awaiting = undefined
        await advance(wizard, field, coerce(field, text))
        return true
      }

      if (field.type === "boolean") {
        const value = coerce(field, text)
        if (value === undefined) return false
        await advance(wizard, field, value)
        return true
      }

      if (field.options && field.options.length > 0) {
        const asNumber = Number(text.trim())
        if (Number.isInteger(asNumber) && asNumber >= 1 && asNumber <= field.options.length) {
          await advance(wizard, field, field.options[asNumber - 1]!.value)
          return true
        }
        const match = field.options.find((option) => option.label.toLowerCase() === text.trim().toLowerCase())
        if (match) {
          await advance(wizard, field, match.value)
          return true
        }
        if (field.custom) {
          await advance(wizard, field, text.trim())
          return true
        }
        return false
      }

      await advance(wizard, field, coerce(field, text))
      return true
    },

    async settled(formID, answer) {
      const wizard = wizards.get(formID)
      if (!wizard) return
      wizards.delete(formID)
      const summary = answer
        ? Object.entries(answer)
            .map(([key, value]) => `${escapeHtml(key)}: ${escapeHtml(answerText(value))}`)
            .join("\n")
        : ""
      await settleMessage(
        wizard,
        `✅ ${bold("Answered in OpenCode")}${summary ? `\n\n${summary}` : ""}`,
      )
    },

    async cancelled(formID) {
      const wizard = wizards.get(formID)
      if (!wizard) return
      wizards.delete(formID)
      await settleMessage(wizard, `🚫 ${bold("Question cancelled in OpenCode")}`)
    },
  }
}
