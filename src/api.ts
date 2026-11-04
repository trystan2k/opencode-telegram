import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/service"
import type { Api, Client, PluginContext, SessionInfo } from "./types.ts"

/**
 * Discover the running OpenCode background service and build an authenticated
 * client. The plugin context already covers sessions, permissions and events,
 * but it does not expose session forms, so the bridge needs a real client for
 * `session.form.reply`.
 */
export async function discoverClient(): Promise<Client | undefined> {
  try {
    const endpoint = await Service.discover()
    if (!endpoint) return undefined
    return OpenCode.make({
      baseUrl: endpoint.url,
      headers: Service.headers(endpoint),
    })
  } catch (error) {
    console.warn("[telegram] could not discover the OpenCode service; form replies will need the TUI", error)
    return undefined
  }
}

type RequestOptions = { signal?: AbortSignal }

export function createApi(ctx: PluginContext, client: Client | undefined): Api {
  const call = async <T>(work: () => Promise<T>): Promise<T> => work()

  return {
    async formReply(sessionID, formID, answer) {
      if (!client) throw new Error("The OpenCode client is unavailable, answer this one in the TUI.")
      await client.session.form.reply({ sessionID, formID, answer } as never)
    },

    async formCancel(sessionID, formID, message) {
      if (!client) return
      await client.session.form
        .cancel({ sessionID, formID, ...(message ? { message } : {}) } as never)
        .catch(() => undefined)
    },

    async permissionReply(sessionID, requestID, decision, message) {
      if (client) {
        await client.permission.reply({
          sessionID,
          requestID,
          decision,
          ...(message ? { message } : {}),
        } as never)
        return
      }
      await ctx.permission.reply({
        sessionID,
        requestID,
        decision,
        ...(message ? { message } : {}),
      } as never)
    },

    sessionGet(sessionID) {
      return call(async () => {
        if (client) return (await client.session.get({ sessionID })) as unknown as SessionInfo
        return (await ctx.session.get({ sessionID })) as unknown as SessionInfo
      })
    },

    sessionContext(sessionID) {
      return call(async () => {
        if (client) return (await client.session.context({ sessionID })) as readonly unknown[]
        return (await ctx.session.context({ sessionID })) as readonly unknown[]
      })
    },

    async sessionList(limit) {
      if (client) {
        const page = await client.session.list({ limit })
        return page.data as unknown as readonly SessionInfo[]
      }
      const page = await ctx.session.list({ limit })
      return page.data as unknown as readonly SessionInfo[]
    },

    async sessionPrompt(sessionID, text) {
      if (client) {
        await client.session.prompt({ sessionID, text })
        return
      }
      await ctx.session.prompt({ sessionID, text })
    },

    async sessionInterrupt(sessionID) {
      if (client) {
        await client.session.interrupt({ sessionID })
        return
      }
      await ctx.session.interrupt({ sessionID })
    },

    async sessionCreate(text) {
      if (client) {
        const created = await client.session.create({})
        await client.session.prompt({ sessionID: created.id, text })
        return created as unknown as SessionInfo
      }
      const created = await ctx.session.create({})
      await ctx.session.prompt({ sessionID: created.id, text })
      return created as unknown as SessionInfo
    },
  }
}

export type { RequestOptions }
