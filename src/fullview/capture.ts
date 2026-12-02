import type {
    FullviewMessage,
    FullviewPart,
    FullviewSnapshot,
    FullviewStats,
    FullviewSystemPart,
    FullviewTool,
} from "./types"

interface CaptureInput {
    readonly sessionID: string
    readonly agent: unknown
    readonly model: {
        readonly id?: unknown
        readonly modelID?: unknown
        readonly providerID?: unknown
        readonly variant?: unknown
    }
    readonly system: readonly any[]
    readonly messages: readonly any[]
    readonly tools: Readonly<Record<string, { readonly description?: unknown; readonly input?: unknown }>>
    readonly options: unknown
}

function simplify(value: unknown, seen: WeakSet<object>, depth: number): unknown {
    if (depth > 16) return "[depth limit]"

    if (value === null) return null
    const kind = typeof value
    if (kind === "string" || kind === "number" || kind === "boolean") return value
    if (kind === "undefined") return undefined
    if (kind === "bigint") return String(value)
    if (kind === "function") return "[function]"
    if (kind === "symbol") return String(value)

    const object = value as object
    if (object instanceof Uint8Array) return `<${object.byteLength} bytes>`
    if (object instanceof ArrayBuffer) return `<${object.byteLength} bytes>`
    if (object instanceof Date) return object.toISOString()
    if (seen.has(object)) return "[circular]"

    seen.add(object)
    try {
        if (Array.isArray(object)) {
            return object.map((item) => simplify(item, seen, depth + 1))
        }
        const output: Record<string, unknown> = {}
        for (const [key, item] of Object.entries(object)) {
            output[key] = simplify(item, seen, depth + 1)
        }
        return output
    } finally {
        seen.delete(object)
    }
}

export function jsonText(value: unknown): string {
    if (value === undefined) return ""
    if (typeof value === "string") return value
    if (typeof value === "bigint" || typeof value === "symbol") return String(value)
    try {
        const simplified = simplify(value, new WeakSet(), 0)
        if (simplified === undefined) return ""
        return JSON.stringify(simplified)
    } catch {
        return String(value)
    }
}

function optionalText(value: unknown): string | undefined {
    const text = jsonText(value)
    return text.length > 0 ? text : undefined
}

function mediaDetail(part: any): string {
    const media = part.media ?? {}
    const source = media.source ?? {}
    const fields: string[] = []

    const mime = source.mediaType ?? media.mime
    if (typeof mime === "string" && mime.length > 0) fields.push(mime)
    if (typeof media.filename === "string" && media.filename.length > 0) {
        fields.push(media.filename)
    }
    if (source.type === "bytes" && source.data?.byteLength !== undefined) {
        fields.push(`${source.data.byteLength} bytes`)
    } else if (source.type === "url" && typeof source.url === "string") {
        fields.push(source.url)
    } else if (source.type === "ref" && typeof source.id === "string") {
        fields.push(`${source.provider ?? "provider"}:${source.id}`)
    } else if (typeof source.type === "string") {
        fields.push(source.type)
    }

    const info = media.info ?? {}
    if (typeof info.width === "number" && typeof info.height === "number") {
        fields.push(`${info.width}x${info.height}`)
    }
    if (typeof info.durationSeconds === "number") {
        fields.push(`${info.durationSeconds}s`)
    }

    return fields.length > 0 ? fields.join(" · ") : "media"
}

function capturePart(part: any): FullviewPart {
    const type = typeof part?.type === "string" ? part.type : "unknown"

    switch (type) {
        case "text":
            return {
                type: "text",
                text: String(part.text ?? ""),
                cache: optionalText(part.cache),
                metadata: optionalText(part.metadata),
            }
        case "reasoning":
            return {
                type: "reasoning",
                text: String(part.text ?? ""),
                encrypted: typeof part.encrypted === "string" && part.encrypted.length > 0,
            }
        case "tool-call":
            return {
                type: "tool-call",
                id: String(part.id ?? ""),
                name: String(part.name ?? ""),
                namespace: part.namespace === undefined ? undefined : String(part.namespace),
                input: jsonText(part.input),
                providerExecuted: part.providerExecuted === true ? true : undefined,
            }
        case "tool-result":
            return {
                type: "tool-result",
                id: String(part.id ?? ""),
                name: String(part.name ?? ""),
                namespace: part.namespace === undefined ? undefined : String(part.namespace),
                result: jsonText(part.result),
            }
        case "media":
            return { type: "media", detail: mediaDetail(part) }
        case "compaction":
            return {
                type: "compaction",
                provider: String(part.provider ?? ""),
                id: part.id === undefined ? undefined : String(part.id),
                text: part.text === null ? null : part.text === undefined ? undefined : String(part.text),
                encrypted: typeof part.encrypted === "string" && part.encrypted.length > 0,
            }
        case "effort":
            return {
                type: "effort",
                effort: part.effort === undefined ? undefined : String(part.effort),
                previous: part.previous === undefined ? undefined : String(part.previous),
            }
        default:
            return { type: "other", kind: type, value: jsonText(part) }
    }
}

function captureMessage(message: any): FullviewMessage {
    const content = Array.isArray(message?.content) ? message.content : []
    return {
        role: typeof message?.role === "string" ? message.role : "unknown",
        parts: content.map(capturePart),
        metadata: optionalText(message?.metadata),
    }
}

function partChars(part: FullviewPart): number {
    switch (part.type) {
        case "text":
            return part.text.length
        case "reasoning":
            return part.text.length
        case "tool-call":
            return part.input.length + part.name.length + (part.namespace?.length ?? 0)
        case "tool-result":
            return part.result.length + part.name.length + (part.namespace?.length ?? 0)
        case "media":
            return part.detail.length
        case "compaction":
            return (part.text?.length ?? 0) + part.provider.length
        case "effort":
            return (part.effort?.length ?? 0)
        case "other":
            return part.value.length
    }
}

function messageChars(message: FullviewMessage): number {
    return message.parts.reduce((total, part) => total + partChars(part), 0)
}

function systemPartChars(part: FullviewSystemPart): number {
    return part.text.length
}

function toolChars(tool: FullviewTool): number {
    return tool.name.length + tool.description.length + tool.input.length
}

export function captureSnapshot(input: CaptureInput): FullviewSnapshot {
    const system = (Array.isArray(input.system) ? input.system : []).map<FullviewSystemPart>(
        (part) => ({
            text: String(part?.text ?? ""),
            cache: optionalText(part?.cache),
            metadata: optionalText(part?.metadata),
        }),
    )

    const tools = Object.entries(input.tools ?? {}).map<FullviewTool>(([name, tool]) => ({
        name,
        description: String(tool.description ?? ""),
        input: jsonText(tool.input),
    }))

    const messages = (Array.isArray(input.messages) ? input.messages : []).map(captureMessage)

    const statsSource = {
        systemParts: system.length,
        systemChars: system.reduce((total, part) => total + systemPartChars(part), 0),
        toolCount: tools.length,
        toolChars: tools.reduce((total, tool) => total + toolChars(tool), 0),
        messageCount: messages.length,
        messageChars: messages.reduce((total, message) => total + messageChars(message), 0),
    }
    const stats: FullviewStats = {
        ...statsSource,
        totalChars:
            statsSource.systemChars + statsSource.toolChars + statsSource.messageChars,
    }

    const model = input.model ?? {}
    return {
        sessionID: input.sessionID,
        capturedAt: Date.now(),
        agent: String(input.agent ?? ""),
        model: {
            providerID: String(model.providerID ?? ""),
            modelID: String(model.modelID ?? model.id ?? ""),
            variant: model.variant === undefined ? undefined : String(model.variant),
        },
        system,
        tools,
        messages,
        options: jsonText(input.options),
        stats,
    }
}
