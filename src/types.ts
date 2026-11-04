import type { OpenCode } from "@opencode/client"
import type { Plugin } from "@opencode/plugin"
import type { BridgeConfig } from "./config.ts"
import type { StateStore } from "./state.ts"
import type { Telegram, TelegramUser } from "./telegram.ts"

export type PluginContext = Plugin.Context
export type Client = ReturnType<typeof OpenCode.make>

/** The slice of `Session.Info` this plugin needs. */
export interface SessionInfo {
  readonly id: string
  readonly title?: string
  readonly parentID?: string
  readonly outcome?: "succeeded" | "failed" | "interrupted"
  readonly time?: { readonly created?: number; readonly updated?: number; readonly idle?: number }
  readonly location?: { readonly directory?: string }
}

export interface Api {
  formReply(sessionID: string, formID: string, answer: Record<string, unknown>): Promise<void>
  formCancel(sessionID: string, formID: string, message?: string): Promise<void>
  permissionReply(
    sessionID: string,
    requestID: string,
    decision: "once" | "always" | "reject",
    message?: string,
  ): Promise<void>
  sessionGet(sessionID: string): Promise<SessionInfo>
  sessionContext(sessionID: string): Promise<readonly unknown[]>
  sessionList(limit: number): Promise<readonly SessionInfo[]>
  sessionPrompt(sessionID: string, text: string): Promise<void>
  sessionInterrupt(sessionID: string): Promise<void>
  sessionCreate(text: string): Promise<SessionInfo>
}

export interface Bridge {
  readonly ctx: PluginContext
  readonly tg: Telegram
  readonly config: BridgeConfig
  readonly state: StateStore
  readonly api: Api
  readonly me: TelegramUser
  readonly hasClient: boolean
}

export interface BridgeHandle {
  stop(): Promise<void>
}
