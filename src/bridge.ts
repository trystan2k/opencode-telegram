import { createApi, discoverClient } from "./api.ts"
import type { BridgeConfig } from "./config.ts"
import { createFormBridge, type FormInfo } from "./forms.ts"
import { createPermissionBridge, type PermissionRequest } from "./permissions.ts"
import { createSessionBridge } from "./sessions.ts"
import { StateStore, claimOwner, ownsBridge, releaseOwner } from "./state.ts"
import { Telegram, subscribeUpdates } from "./telegram.ts"
import { registerTool } from "./tool.ts"
import type { Bridge, BridgeHandle, PluginContext } from "./types.ts"

/**
 * Wire the bridge for one location. Only the owner instance (see `state.ts`)
 * runs this; everyone else waits and retries from `index.ts`.
 */
export async function createBridge(ctx: PluginContext, config: BridgeConfig): Promise<BridgeHandle> {
  const tg = new Telegram(config.token, config.apiBase)
  const me = await tg.getMe()

  const state = new StateStore(ctx.storage, config.token)
  await state.load()

  if (config.chatID && !state.paired) {
    await state.pair({ chatID: config.chatID, userID: 0, at: Date.now() })
  }

  const client = await discoverClient()
  const api = createApi(ctx, client)
  const bridge: Bridge = { ctx, tg, config, state, api, me, hasClient: Boolean(client) }

  const forms = createFormBridge(bridge)
  const permissions = createPermissionBridge(bridge)
  const sessions = createSessionBridge(bridge)

  await registerTool(bridge, sessions)
  if (config.autoEvents) await registerAutoEvents(bridge, sessions)

  const controller = new AbortController()

  const unsubscribe = subscribeUpdates(
    config.token,
    async (update) => {
      const callback = update.callback_query
      if (callback) {
        const chatID = String(callback.message?.chat.id ?? callback.from.id)
        const data = callback.data ?? ""
        let handled = false
        if (config.forms) handled = await forms.handleCallback(data, chatID)
        if (!handled && config.permissions) handled = await permissions.handleCallback(data, chatID)
        if (!handled) handled = await sessions.handleCallback(data, chatID)
        await tg.answerCallback(callback.id).catch(() => undefined)
        return handled
      }

      const message = update.message
      if (!message) return false
      const chatID = String(message.chat.id)
      const text = message.text ?? ""
      if (!text.startsWith("/")) {
        if (config.forms && (await forms.handleText(chatID, text))) return true
        if (config.permissions && (await permissions.handleText(chatID, text))) return true
      }
      return sessions.handleMessage(message)
    },
    config.pollTimeoutSeconds,
    config.apiBase,
  )

  void pumpEvents(bridge, controller.signal, { forms, permissions, sessions })

  await tg.setMyCommands().catch(() => undefined)

  return {
    async stop() {
      controller.abort()
      unsubscribe()
    },
  }
}

interface Bridges {
  forms: ReturnType<typeof createFormBridge>
  permissions: ReturnType<typeof createPermissionBridge>
  sessions: ReturnType<typeof createSessionBridge>
}

async function pumpEvents(bridge: Bridge, signal: AbortSignal, bridges: Bridges): Promise<void> {
  const types = [
    "form.created",
    "form.replied",
    "form.cancelled",
    "permission.asked",
    "permission.replied",
    "session.idle",
    "session.execution.started",
    "session.execution.succeeded",
    "session.execution.failed",
    "session.execution.interrupted",
  ] as const

  try {
    for await (const event of bridge.ctx.event.subscribe({ types: [...types], signal })) {
      try {
        switch (event.type) {
          case "form.created": {
            if (!bridge.config.forms) break
            await bridges.forms.start(event.data.form as unknown as FormInfo)
            break
          }
          case "form.replied": {
            await bridges.forms.settled(
              event.data.id,
              event.data.answer as unknown as Record<string, unknown>,
            )
            break
          }
          case "form.cancelled": {
            await bridges.forms.cancelled(event.data.id)
            break
          }
          case "permission.asked": {
            if (!bridge.config.permissions) break
            await bridges.permissions.asked(event.data as unknown as PermissionRequest)
            break
          }
          case "permission.replied": {
            await bridges.permissions.replied(event.data.requestID, event.data.reply)
            break
          }
          case "session.idle":
          case "session.execution.succeeded": {
            await bridges.sessions.idle(event.data.sessionID)
            break
          }
          case "session.execution.started": {
            await bridges.sessions.started(event.data.sessionID)
            break
          }
          case "session.execution.failed": {
            await bridges.sessions.failed(event.data.sessionID, event.data.error)
            break
          }
          case "session.execution.interrupted": {
            await bridges.sessions.interrupted(event.data.sessionID, event.data.reason)
            break
          }
          default:
            break
        }
      } catch (error) {
        console.error(`[telegram] failed to handle ${event.type}`, error)
      }
    }
  } catch (error) {
    if (signal.aborted) return
    console.error("[telegram] event stream ended", error)
  }
}

const TEST_COMMAND =
  /(^|[\s;&|])(bun|npm|pnpm|yarn)\s+(run\s+)?test|(^|[\s;&|])(vitest|jest|pytest|go\s+test|cargo\s+test|phpunit|rspec|mocha)\b/i

/**
 * Best-effort progress derived from tool calls, for people who do not want to
 * rely on the model remembering to call `telegram_event`.
 */
async function registerAutoEvents(bridge: Bridge, sessions: Bridges["sessions"]): Promise<void> {
  const runningTests = new Map<string, string>()

  await bridge.ctx.tool.hook("execute.before", (event) => {
    const tool = event.tool
    if (tool === "todowrite" || tool === "todo_write" || tool === "plan") {
      void sessions.progress({ sessionID: event.sessionID, kind: "plan.created" })
      return
    }

    if (tool !== "shell") return
    const input = event.input as { command?: unknown } | undefined
    const command = typeof input?.command === "string" ? input.command : ""
    if (!TEST_COMMAND.test(command)) return

    runningTests.set(event.id, command)
    void sessions.progress({
      sessionID: event.sessionID,
      kind: "tests.started",
      detail: command,
    })
  })

  await bridge.ctx.tool.hook("execute.after", (event) => {
    const command = runningTests.get(event.id)
    if (command === undefined) return
    runningTests.delete(event.id)
    void sessions.progress({
      sessionID: event.sessionID,
      kind: event.status === "completed" ? "tests.finished" : "tests.failed",
      detail: command,
    })
  })
}

export { claimOwner, ownsBridge, releaseOwner }
