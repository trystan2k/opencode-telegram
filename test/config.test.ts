import assert from "node:assert/strict"
import { test } from "node:test"
import { parseConfig } from "../src/config.ts"

test("reads the token and chat from the environment", () => {
  const config = parseConfig(undefined, {
    TELEGRAM_BOT_TOKEN: " 123:abc ",
    TELEGRAM_CHAT_ID: "42",
  })
  assert.equal(config.token, "123:abc")
  assert.equal(config.chatID, "42")
})

test("options win over the environment", () => {
  const config = parseConfig({ token: "from-options", chatID: 7 }, { TELEGRAM_BOT_TOKEN: "from-env" })
  assert.equal(config.token, "from-options")
  assert.equal(config.chatID, "7")
})

test("defaults are quiet but useful", () => {
  const config = parseConfig({}, {})
  assert.equal(config.notifications.idle, true)
  assert.equal(config.notifications.failed, true)
  assert.equal(config.notifications.started, false)
  assert.equal(config.forms, true)
  assert.equal(config.permissions, true)
  assert.equal(config.instruction, true)
  assert.equal(config.autoEvents, false)
  assert.equal(config.pollTimeoutSeconds, 25)
})

test("notification switches accept booleans and strings", () => {
  const config = parseConfig(
    { notifications: { idle: false, failed: "false", started: "true" } },
    {},
  )
  assert.equal(config.notifications.idle, false)
  assert.equal(config.notifications.failed, false)
  assert.equal(config.notifications.started, true)
  assert.equal(config.notifications.interrupted, true)
})
