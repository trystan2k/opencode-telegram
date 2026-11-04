/**
 * Process-wide and durable state.
 *
 * OpenCode loads one plugin instance per location, and this plugin only lets one
 * instance own the bridge for a bot token (otherwise every open project would
 * answer the same Telegram message). The owner is tracked in a `globalThis`
 * registry so it survives plugin reloads inside one server process, and the
 * pairing/active-session/message routing is persisted through `ctx.storage`.
 */

export interface Pairing {
  readonly chatID: string
  readonly userID: number
  readonly at: number
}

export interface RouteEntry {
  readonly messageID: number
  readonly sessionID: string
}

interface Registry {
  owner?: { token: string; directory: string }
  pairing: Map<string, Pairing>
  active: Map<string, string>
  routes: Map<string, Map<number, string>>
}

const REGISTRY = Symbol.for("opencode-telegram.state.v1")

function registry(): Registry {
  const scope = globalThis as unknown as Record<symbol, Registry | undefined>
  const existing = scope[REGISTRY]
  if (existing) return existing
  const created: Registry = { pairing: new Map(), active: new Map(), routes: new Map() }
  scope[REGISTRY] = created
  return created
}

/* -------------------------------------------------------------------------- */
/* Ownership                                                                  */
/* -------------------------------------------------------------------------- */

export function claimOwner(token: string, directory: string): boolean {
  const state = registry()
  if (!state.owner) {
    state.owner = { token, directory }
    return true
  }
  return state.owner.token === token && state.owner.directory === directory
}

export function releaseOwner(token: string, directory: string): void {
  const state = registry()
  if (state.owner?.token === token && state.owner.directory === directory) state.owner = undefined
}

export function ownsBridge(token: string, directory: string): boolean {
  const owner = registry().owner
  return owner?.token === token && owner.directory === directory
}

/* -------------------------------------------------------------------------- */
/* Durable + in-memory state for the owner                                    */
/* -------------------------------------------------------------------------- */

interface StorageLike {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

const MAX_ROUTES = 200

export class StateStore {
  private readonly state = registry()
  private readonly routes = new Map<number, string>()
  private pairing: Pairing | undefined
  private active: string | undefined

  constructor(
    private readonly storage: StorageLike,
    private readonly token: string,
  ) {}

  async load(): Promise<void> {
    const shared = this.state

    const storedPairing = (await this.storage.get("pairing").catch(() => undefined)) as Pairing | undefined
    this.pairing = storedPairing ?? shared.pairing.get(this.token)

    const storedActive = (await this.storage.get("active").catch(() => undefined)) as string | undefined
    this.active = storedActive ?? shared.active.get(this.token)

    const storedRoutes = (await this.storage.get("routes").catch(() => undefined)) as RouteEntry[] | undefined
    for (const entry of storedRoutes ?? []) {
      if (typeof entry?.messageID === "number" && typeof entry?.sessionID === "string") {
        this.routes.set(entry.messageID, entry.sessionID)
      }
    }
    const sharedRoutes = shared.routes.get(this.token)
    for (const [messageID, sessionID] of sharedRoutes ?? []) this.routes.set(messageID, sessionID)

    if (this.pairing) shared.pairing.set(this.token, this.pairing)
    if (this.active) shared.active.set(this.token, this.active)
  }

  get paired(): Pairing | undefined {
    return this.pairing
  }

  async pair(pairing: Pairing): Promise<void> {
    this.pairing = pairing
    this.state.pairing.set(this.token, pairing)
    await this.storage.set("pairing", pairing).catch(() => undefined)
  }

  get activeSession(): string | undefined {
    return this.active
  }

  async setActive(sessionID: string | undefined): Promise<void> {
    this.active = sessionID
    if (sessionID) this.state.active.set(this.token, sessionID)
    else this.state.active.delete(this.token)
    await this.storage.set("active", sessionID ?? null).catch(() => undefined)
  }

  route(messageID: number, sessionID: string): void {
    this.routes.set(messageID, sessionID)
    while (this.routes.size > MAX_ROUTES) {
      const oldest = this.routes.keys().next()
      if (oldest.done) break
      this.routes.delete(oldest.value)
    }
    this.persistRoutes()
  }

  sessionFor(messageID: number | undefined): string | undefined {
    if (messageID === undefined) return undefined
    return this.routes.get(messageID)
  }

  private persistRoutes(): void {
    const entries: RouteEntry[] = [...this.routes].map(([messageID, sessionID]) => ({ messageID, sessionID }))
    this.state.routes.set(this.token, new Map(this.routes))
    void this.storage.set("routes", entries).catch(() => undefined)
  }
}
