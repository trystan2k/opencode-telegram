import assert from "node:assert/strict"
import { test } from "node:test"
import { assistantText, clip, escapeHtml, eventLabel, sessionLabel } from "../src/format.ts"

test("escapeHtml protects Telegram's parse mode", () => {
  assert.equal(escapeHtml("<b>a & b</b>"), "&lt;b&gt;a &amp; b&lt;/b&gt;")
})

test("clip keeps short text and truncates long text", () => {
  assert.equal(clip("hello", 10), "hello")
  assert.equal(clip("hello world", 8), "hello w…")
})

test("sessionLabel includes a short id", () => {
  assert.equal(sessionLabel("Fix the parser", "ses_1234567890"), "Fix the parser · 567890")
  assert.equal(sessionLabel(undefined, "ses_abcdef"), "Untitled session · abcdef")
})

test("assistantText joins text parts and ignores reasoning and tools", () => {
  const message = {
    type: "assistant",
    content: [
      { type: "reasoning", text: "thinking" },
      { type: "text", text: "first" },
      { type: "tool", name: "shell" },
      { type: "text", text: "second" },
    ],
  }
  assert.equal(assistantText(message), "first\n\nsecond")
  assert.equal(assistantText({ type: "user", content: [] }), "")
  assert.equal(assistantText(undefined), "")
})

test("eventLabel falls back to the raw kind", () => {
  assert.equal(eventLabel("plan.created"), "📋 Plan ready")
  assert.equal(eventLabel("something.else"), "ℹ️ something.else")
})
