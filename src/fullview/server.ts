import type { Plugin } from "@opencode/plugin"
import { captureSnapshot } from "./capture"
import { fullviewRpc, type FullviewSnapshot } from "./types"

const MAX_SESSIONS = 16

export async function registerFullview(context: Plugin.Context) {
    const snapshots = new Map<string, FullviewSnapshot>()

    const hook = await context.session.hook("context", (input) => {
        try {
            snapshots.set(input.sessionID, captureSnapshot(input))
            while (snapshots.size > MAX_SESSIONS) {
                const oldest = snapshots.keys().next().value
                if (oldest === undefined) break
                snapshots.delete(oldest)
            }
        } catch (error) {
            console.error("nextcode: fullview capture failed", error)
        }
    })

    const rpc = await context.rpc.register(fullviewRpc, {
        snapshot: async (input) => {
            const sessionID = (input as { sessionID?: unknown } | undefined)?.sessionID
            const snapshot = typeof sessionID === "string" ? snapshots.get(sessionID) : undefined
            return JSON.parse(JSON.stringify({ snapshot: snapshot ?? null }))
        },
    })

    return async () => {
        await Promise.allSettled([hook.dispose(), rpc.dispose()])
    }
}
