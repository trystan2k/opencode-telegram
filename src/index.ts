import { Plugin } from "@opencode/plugin"
import { createBridge } from "./bridge.ts"
import { parseConfig } from "./config.ts"
import { claimOwner, releaseOwner } from "./state.ts"
import type { BridgeHandle } from "./types.ts"

/**
 * opencode-telegram
 *
 * Bridges a session to a Telegram chat:
 *
 * - `question` forms and other session forms are mirrored with inline buttons,
 *   and the answer is submitted through `session.form.reply`.
 * - permission prompts are mirrored with allow/always/reject buttons.
 * - a finished turn, a failure or an interruption is announced with the last
 *   assistant message, and replying to that message continues the session.
 * - `telegram_event` lets the agent report milestones (plan, implementation,
 *   tests) to the chat.
 *
 * One plugin instance per OpenCode location exists, but only one of them may
 * poll the bot. Ownership is claimed through a process-wide registry; the
 * others retry so the bridge survives a reload of the owning location.
 */
export default Plugin.define({
  id: "opencode-telegram",
  async setup(ctx) {
    const config = parseConfig(ctx.options, process.env)
    if (!config.token) {
      console.warn("[telegram] TELEGRAM_BOT_TOKEN (or the `token` option) is not set; the bridge is disabled")
      return
    }

    let handle: BridgeHandle | undefined
    let stopped = false

    const tryStart = async (): Promise<void> => {
      if (stopped || handle) return
      if (!claimOwner(config.token, ctx.location.directory)) return
      try {
        handle = await createBridge(ctx, config)
        console.info("[telegram] bridge connected")
      } catch (error) {
        releaseOwner(config.token, ctx.location.directory)
        console.error("[telegram] failed to start the bridge", error)
      }
    }

    await tryStart()
    const retry = setInterval(() => void tryStart(), 15_000)

    return async () => {
      stopped = true
      clearInterval(retry)
      await handle?.stop()
      handle = undefined
      releaseOwner(config.token, ctx.location.directory)
    }
  },
})
