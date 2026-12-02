import type { Plugin } from "@opencode/plugin/tui"
import { fullviewRpc, type FullviewSnapshot } from "./types"

export async function loadSnapshot(
    context: Plugin.Context,
    sessionID: string,
): Promise<FullviewSnapshot | null> {
    const location = context.data.session.get(sessionID)?.location ?? context.location
    const response = await context.client.rpc.call({
        rpcID: fullviewRpc.id,
        method: "snapshot",
        input: { sessionID },
        ...(location ? { location } : {}),
    })
    const output = response.output as { snapshot?: FullviewSnapshot | null } | undefined
    return output?.snapshot ?? null
}
