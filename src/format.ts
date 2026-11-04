/** Formatting helpers shared by the bridge. Pure functions only. */

export function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

/** Clamp to `max` characters, appending an ellipsis when the text was cut. */
export function clip(text: string, max: number): string {
  const normalized = text.replace(/\r\n/g, "\n").trim()
  if (normalized.length <= max) return normalized
  return `${normalized.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

/** First `max` lines of a text block. */
export function head(text: string, max: number): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n")
  if (lines.length <= max) return text
  return `${lines.slice(0, max).join("\n")}\n…`
}

export function code(text: string): string {
  return `<code>${escapeHtml(text)}</code>`
}

export function bold(text: string): string {
  return `<b>${escapeHtml(text)}</b>`
}

export function italic(text: string): string {
  return `<i>${escapeHtml(text)}</i>`
}

/** Human label for a session, with a short id so two tabs stay distinguishable. */
export function sessionLabel(title: string | undefined, sessionID: string): string {
  const name = title?.trim() || "Untitled session"
  return `${name} · ${sessionID.slice(-6)}`
}

const EVENT_LABELS: Record<string, string> = {
  "plan.created": "📋 Plan ready",
  "plan.approved": "👍 Plan approved",
  "implementation.started": "🔨 Implementation started",
  "implementation.finished": "✅ Implementation finished",
  "tests.started": "🧪 Tests started",
  "tests.finished": "🧪 Tests finished",
  "tests.failed": "❌ Tests failed",
  "review.started": "🔍 Review started",
  "review.finished": "🔍 Review finished",
  "commit.created": "📦 Commit created",
  "blocked": "⛔ Blocked",
  "custom": "ℹ️ Update",
}

export function eventLabel(kind: string): string {
  return EVENT_LABELS[kind] ?? `ℹ️ ${kind}`
}

export const EVENT_KINDS = Object.keys(EVENT_LABELS) as Array<keyof typeof EVENT_LABELS>

/** Render a form answer value the way a person reads it. */
export function answerText(value: unknown): string {
  if (Array.isArray(value)) return value.length > 0 ? value.map(String).join(", ") : "(skipped)"
  if (typeof value === "boolean") return value ? "yes" : "no"
  if (value === undefined || value === null || value === "") return "(skipped)"
  return String(value)
}

/** Extract the visible text of an assistant message from `session.context`. */
export function assistantText(message: unknown): string {
  if (typeof message !== "object" || message === null) return ""
  const record = message as { type?: unknown; content?: unknown }
  if (record.type !== "assistant" || !Array.isArray(record.content)) return ""
  const parts: string[] = []
  for (const part of record.content) {
    if (typeof part !== "object" || part === null) continue
    const entry = part as { type?: unknown; text?: unknown }
    if (entry.type === "text" && typeof entry.text === "string") parts.push(entry.text)
  }
  return parts.join("\n\n").trim()
}

/** Describe a structured session error without dumping an object at the user. */
export function errorText(error: unknown): string {
  if (typeof error === "string") return error
  if (typeof error === "object" && error !== null) {
    const record = error as { message?: unknown; name?: unknown; _tag?: unknown }
    if (typeof record.message === "string") return record.message
    if (typeof record._tag === "string") return record._tag
    if (typeof record.name === "string") return record.name
    try {
      return JSON.stringify(error)
    } catch {
      return "Unknown error"
    }
  }
  return "Unknown error"
}
