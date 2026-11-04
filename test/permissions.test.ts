import assert from "node:assert/strict"
import { test } from "node:test"
import { createPermissionBridge, type PermissionRequest } from "../src/permissions.ts"
import type { Bridge } from "../src/types.ts"

interface Sent {
  chatID: string
  text: string
  keyboard: unknown
}

interface Edited {
  messageID: number
  text: string
}

interface Reply {
  sessionID: string
  requestID: string
  decision: string
  message?: string
}

function harness() {
  const sent: Sent[] = []
  const edited: Edited[] = []
  const replies: Reply[] = []

  const tg = {
    async sendMessage(chatID: string, text: string, options: { keyboard?: unknown } = {}) {
      sent.push({ chatID, text, keyboard: options.keyboard })
      return { message_id: sent.length, date: 0, chat: { id: Number(chatID), type: "private" } }
    },
    async editMessage(_chatID: string, messageID: number, text: string) {
      edited.push({ messageID, text })
    },
  }

  const api = {
    async permissionReply(
      sessionID: string,
      requestID: string,
      decision: "once" | "always" | "reject",
      message?: string,
    ) {
      replies.push({ sessionID, requestID, decision, ...(message ? { message } : {}) })
    },
    async sessionGet() {
      return { id: "ses_demo", title: "Demo session" }
    },
  }

  const state = { paired: { chatID: "42", userID: 7, at: 0 } }

  const bridge = { tg, api, state, config: {} } as unknown as Bridge
  return { bridge, sent, edited, replies }
}

function request(overrides: Partial<PermissionRequest> = {}): PermissionRequest {
  return {
    id: "per_1",
    sessionID: "ses_demo",
    action: "tool.use",
    resources: ["shell"],
    ...overrides,
  }
}

test("a permission prompt is mirrored with allow and reject buttons", async () => {
  const { bridge, sent } = harness()
  const permissions = createPermissionBridge(bridge)

  await permissions.asked(request())

  assert.equal(sent.length, 1)
  assert.match(sent[0]!.text, /Permission requested/)
  const keyboard = sent[0]!.keyboard as Array<Array<{ callback_data: string }>>
  assert.deepEqual(
    keyboard.flat().map((button) => button.callback_data),
    ["p|per_1|once", "p|per_1|reject", "r|per_1"],
  )
})

test("allow once answers through the permission API and settles the message", async () => {
  const { bridge, replies, edited } = harness()
  const permissions = createPermissionBridge(bridge)

  await permissions.asked(request())
  assert.equal(await permissions.handleCallback("p|per_1|once", "42"), true)

  assert.deepEqual(replies, [
    { sessionID: "ses_demo", requestID: "per_1", decision: "once" },
  ])
  assert.match(edited.at(-1)?.text ?? "", /Allowed once/)
})

test("always allow is offered when the request can be saved", async () => {
  const { bridge, sent } = harness()
  const permissions = createPermissionBridge(bridge)

  await permissions.asked(request({ save: ["tool.use:shell"] }))

  const keyboard = sent[0]!.keyboard as Array<Array<{ callback_data: string }>>
  assert.ok(keyboard.flat().some((button) => button.callback_data === "p|per_1|always"))
})

test("rejecting with a reason captures the next message", async () => {
  const { bridge, replies, edited } = harness()
  const permissions = createPermissionBridge(bridge)

  await permissions.asked(request())
  assert.equal(await permissions.handleCallback("r|per_1", "42"), true)
  assert.match(edited.at(-1)?.text ?? "", /reason/i)

  assert.equal(await permissions.handleText("42", "not on production"), true)
  assert.deepEqual(replies, [
    { sessionID: "ses_demo", requestID: "per_1", decision: "reject", message: "not on production" },
  ])
})

test("an answer given in the TUI settles the Telegram message", async () => {
  const { bridge, edited } = harness()
  const permissions = createPermissionBridge(bridge)

  await permissions.asked(request())
  await permissions.replied("per_1", "always")

  assert.match(edited.at(-1)?.text ?? "", /Always allowed in OpenCode/)
})

test("callbacks and text from another chat are ignored", async () => {
  const { bridge, replies } = harness()
  const permissions = createPermissionBridge(bridge)

  await permissions.asked(request())

  assert.equal(await permissions.handleCallback("p|per_1|once", "999"), false)
  assert.equal(await permissions.handleText("999", "reason"), false)
  assert.equal(replies.length, 0)
})
