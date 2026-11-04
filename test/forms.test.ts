import assert from "node:assert/strict"
import { test } from "node:test"
import { createFormBridge, type FormInfo } from "../src/forms.ts"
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
  formID: string
  answer: Record<string, unknown>
}

function harness() {
  const sent: Sent[] = []
  const edited: Edited[] = []
  const replies: Reply[] = []
  const cancelled: string[] = []

  const tg = {
    async sendMessage(chatID: string, text: string, options: { keyboard?: unknown } = {}) {
      sent.push({ chatID, text, keyboard: options.keyboard })
      return { message_id: sent.length, date: 0, chat: { id: Number(chatID), type: "private" } }
    },
    async editMessage(_chatID: string, messageID: number, text: string) {
      edited.push({ messageID, text })
    },
    async answerCallback() {},
  }

  const api = {
    async formReply(sessionID: string, formID: string, answer: Record<string, unknown>) {
      replies.push({ sessionID, formID, answer })
    },
    async formCancel(_sessionID: string, formID: string) {
      cancelled.push(formID)
    },
    async sessionGet() {
      return { id: "ses_demo", title: "Demo session" }
    },
  }

  const state = { paired: { chatID: "42", userID: 7, at: 0 } }

  const bridge = { tg, api, state, config: {} } as unknown as Bridge
  return { bridge, sent, edited, replies, cancelled }
}

function form(fields: FormInfo["fields"]): FormInfo {
  return { id: "frm_1", sessionID: "ses_demo", title: "Questions", fields }
}

test("single choice answers are submitted through the form API", async () => {
  const { bridge, replies, sent } = harness()
  const forms = createFormBridge(bridge)

  await forms.start(
    form([
      {
        key: "q0",
        type: "string",
        title: "Style",
        description: "Pick one",
        required: true,
        options: [{ value: "Diff", label: "Diff" }],
        custom: true,
      },
    ]),
  )

  // A notice plus the first step.
  assert.equal(sent.length, 2)
  assert.equal(await forms.handleCallback("q|frm_1|q0|0", "42"), true)
  assert.deepEqual(replies, [{ sessionID: "ses_demo", formID: "frm_1", answer: { q0: "Diff" } }])
})

test("multiselect toggles and submits every selected value", async () => {
  const { bridge, replies } = harness()
  const forms = createFormBridge(bridge)

  await forms.start(
    form([
      {
        key: "q0",
        type: "multiselect",
        title: "Checks",
        required: true,
        options: [
          { value: "A", label: "A" },
          { value: "B", label: "B" },
        ],
        custom: true,
      },
    ]),
  )

  await forms.handleCallback("t|frm_1|q0|0", "42")
  await forms.handleCallback("t|frm_1|q0|1", "42")
  await forms.handleCallback("d|frm_1|q0", "42")

  assert.deepEqual(replies.at(0)?.answer, { q0: ["A", "B"] })
})

test("a typed number selects an option", async () => {
  const { bridge, replies } = harness()
  const forms = createFormBridge(bridge)

  await forms.start(
    form([
      {
        key: "q0",
        type: "string",
        title: "Style",
        required: true,
        options: [
          { value: "Diff", label: "Diff" },
          { value: "Code", label: "Code" },
        ],
        custom: true,
      },
    ]),
  )

  assert.equal(await forms.handleText("42", "2"), true)
  assert.deepEqual(replies.at(0)?.answer, { q0: "Code" })
})

test("a custom answer is captured as the next message", async () => {
  const { bridge, replies } = harness()
  const forms = createFormBridge(bridge)

  await forms.start(
    form([
      {
        key: "q0",
        type: "string",
        title: "Anything else?",
        required: false,
        custom: true,
      },
    ]),
  )

  await forms.handleCallback("x|frm_1|q0", "42")
  assert.equal(await forms.handleText("42", "use Postgres"), true)
  assert.deepEqual(replies.at(0)?.answer, { q0: "use Postgres" })
})

test("skipping a required=false field omits the key", async () => {
  const { bridge, replies } = harness()
  const forms = createFormBridge(bridge)

  await forms.start(
    form([
      {
        key: "q0",
        type: "string",
        title: "Optional",
        required: false,
        options: [{ value: "x", label: "x" }],
      },
    ]),
  )

  await forms.handleCallback("k|frm_1|q0", "42")
  assert.deepEqual(replies.at(0)?.answer, {})
})

test("cancelling cancels the form and settles the message", async () => {
  const { bridge, cancelled, edited } = harness()
  const forms = createFormBridge(bridge)

  await forms.start(
    form([{ key: "q0", type: "string", title: "Style", required: true, custom: true }]),
  )

  assert.equal(await forms.handleCallback("c|frm_1", "42"), true)
  assert.deepEqual(cancelled, ["frm_1"])
  assert.match(edited.at(-1)?.text ?? "", /cancelled/i)
})

test("a form answered in the TUI settles the Telegram message", async () => {
  const { bridge, edited } = harness()
  const forms = createFormBridge(bridge)

  await forms.start(
    form([{ key: "q0", type: "string", title: "Style", required: true, custom: true }]),
  )

  await forms.settled("frm_1", { q0: "Diff" })
  assert.match(edited.at(-1)?.text ?? "", /Answered in OpenCode/)
})

test("callbacks from another chat are ignored", async () => {
  const { bridge, replies } = harness()
  const forms = createFormBridge(bridge)

  await forms.start(
    form([{ key: "q0", type: "string", title: "Style", required: true, options: [{ value: "A", label: "A" }] }]),
  )

  assert.equal(await forms.handleCallback("q|frm_1|q0|0", "999"), false)
  assert.equal(replies.length, 0)
})
