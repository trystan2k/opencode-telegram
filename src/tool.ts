import { EVENT_KINDS } from "./format.ts"
import type { SessionBridge } from "./sessions.ts"
import type { Bridge } from "./types.ts"

/**
 * The agent-facing half of the bridge: a tool to emit progress, and a short
 * system instruction telling it when that is worth doing.
 */

const INSTRUCTION = [
  "You are being followed over Telegram.",
  "Emit short progress updates with the `telegram_event` tool: `plan.created` once you have a plan,",
  "`implementation.started` and `implementation.finished` around code changes,",
  "`tests.started` and `tests.finished` (or `tests.failed`) around test runs.",
  "Keep the `detail` to one or two lines. Do not wait for an acknowledgement, and keep working.",
  "The user may reply from Telegram at any time; treat those messages as normal user input.",
].join(" ")

export async function registerTool(bridge: Bridge, sessions: SessionBridge): Promise<void> {
  await bridge.ctx.tool.transform((editor) => {
    editor.add({
      name: "telegram_event",
      description:
        "Send a short progress update to the user's Telegram chat. Use it when a plan is ready, when implementation starts or finishes, and when tests start or finish. Do not use it for routine narration.",
      input: {
        type: "object",
        properties: {
          kind: {
            type: "string",
            enum: EVENT_KINDS,
            description: "The milestone being reported.",
          },
          detail: {
            type: "string",
            description: "One or two lines of context for the milestone.",
          },
        },
        required: ["kind"],
        additionalProperties: false,
      },
      options: { codemode: false },
      execute: async (input, context) => {
        const value = input as { kind: string; detail?: string }
        await sessions.progress({
          sessionID: context.sessionID,
          kind: value.kind,
          ...(value.detail ? { detail: value.detail } : {}),
        })
        return { content: `Sent "${value.kind}" to Telegram.` }
      },
    })
  })

  if (bridge.config.instruction) {
    await bridge.ctx.session.hook("context", (event) => {
      event.system.push({ type: "text", text: INSTRUCTION } as never)
    })
  }
}
