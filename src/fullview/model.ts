import { formatCount } from "../usage"
import type {
    FullviewMessage,
    FullviewPart,
    FullviewSnapshot,
    FullviewSystemPart,
    FullviewTool,
} from "./types"

export type FullviewRowKind =
    | "overview"
    | "system-header"
    | "system"
    | "tools-header"
    | "tool"
    | "messages-header"
    | "message"
    | "tool-group"
    | "options"
    | "meta"

export interface FullviewRow {
    readonly id: string
    readonly kind: FullviewRowKind
    readonly index: number
    readonly label: string
    readonly chars: number
    readonly parent?: string
    readonly expanded?: boolean
}

const SEPARATOR = "─".repeat(44)

function preview(text: string, limit: number): string {
    const line = text.replace(/\s+/g, " ").trim()
    if (line.length <= limit) return line
    return line.slice(0, Math.max(0, limit - 1)) + "…"
}

function pretty(value: string): string {
    const trimmed = value.trim()
    if (trimmed.length === 0) return ""
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value
    try {
        return JSON.stringify(JSON.parse(trimmed), null, 2)
    } catch {
        return value
    }
}

function dateText(value: number): string {
    const date = new Date(value)
    const pad = (part: number) => String(part).padStart(2, "0")
    return (
        `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
        `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    )
}

function systemChars(part: FullviewSystemPart): number {
    return part.text.length
}

function toolChars(tool: FullviewTool): number {
    return tool.name.length + tool.description.length + tool.input.length
}

function partChars(part: FullviewPart): number {
    switch (part.type) {
        case "text":
            return part.text.length
        case "reasoning":
            return part.text.length
        case "tool-call":
            return part.name.length + part.input.length
        case "tool-result":
            return part.name.length + part.result.length
        case "media":
            return part.detail.length
        case "compaction":
            return part.provider.length + (part.text?.length ?? 0)
        case "effort":
            return (part.effort?.length ?? 0) + (part.previous?.length ?? 0)
        case "other":
            return part.kind.length + part.value.length
    }
}

function messageChars(message: FullviewMessage): number {
    return message.parts.reduce((total, part) => total + partChars(part), 0)
}

function metadataSummary(value: string): string {
    if (value.length <= 1000) return pretty(value)
    try {
        const parsed = JSON.parse(value)
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return `${formatCount(value.length)} chars · keys: ${Object.keys(parsed).join(", ")}`
        }
    } catch {
        // fall through to the size-only summary
    }
    return `${formatCount(value.length)} chars`
}

function partSummary(parts: readonly FullviewPart[]): string[] {
    const summary: string[] = []
    const toolCalls = parts.filter((part) => part.type === "tool-call").length
    const toolResults = parts.filter((part) => part.type === "tool-result").length
    const media = parts.filter((part) => part.type === "media").length
    if (toolCalls > 0) summary.push(`${toolCalls} call${toolCalls === 1 ? "" : "s"}`)
    if (toolResults > 0) summary.push(`${toolResults} result${toolResults === 1 ? "" : "s"}`)
    if (media > 0) summary.push(`${media} media`)
    return summary
}

function messagePreview(message: FullviewMessage): string {
    for (const part of message.parts) {
        if (part.type === "text" || part.type === "reasoning") {
            const text = preview(part.text, 32)
            if (text.length > 0) return text
        }
        if (part.type === "tool-result") return part.name
    }
    return ""
}

function systemLabel(part: FullviewSystemPart, index: number): string {
    const text = preview(part.text, 34)
    return `S${index + 1} · ${formatCount(systemChars(part))}${text ? ` · ${text}` : ""}`
}

function hasToolCall(message: FullviewMessage): boolean {
    return message.parts.some((part) => part.type === "tool-call")
}

function toolRunEnd(messages: readonly FullviewMessage[], start: number): number {
    let end = start
    while (end < messages.length) {
        const message = messages[end]
        if (message.role === "tool") {
            end += 1
            continue
        }
        if (message.role === "assistant" && hasToolCall(message)) {
            end += 1
            continue
        }
        break
    }
    return end
}

function toolRunChars(messages: readonly FullviewMessage[], start: number, end: number): number {
    let total = 0
    for (let index = start; index < end; index++) total += messageChars(messages[index])
    return total
}

function toolRunLabel(
    messages: readonly FullviewMessage[],
    start: number,
    end: number,
    expanded: boolean,
): string {
    let calls = 0
    let results = 0
    const names: string[] = []
    for (let index = start; index < end; index++) {
        const message = messages[index]
        if (message.role === "tool") results += 1
        for (const part of message.parts) {
            if (part.type !== "tool-call") continue
            calls += 1
            if (!names.includes(part.name)) names.push(part.name)
        }
    }
    const marker = expanded ? "▾" : "▸"
    const range = end - start === 1 ? `#${start + 1}` : `#${start + 1}–#${end}`
    const tools =
        names.length > 0
            ? ` · ${names
                  .slice(0, 3)
                  .map((name) => preview(name, 14))
                  .join(", ")}${names.length > 3 ? "…" : ""}`
            : ""
    return (
        `${marker} ${range} tool run · ${calls} call${calls === 1 ? "" : "s"}` +
        ` · ${results} result${results === 1 ? "" : "s"}` +
        ` · ${formatCount(toolRunChars(messages, start, end))}${tools}`
    )
}

function messageRow(
    message: FullviewMessage,
    index: number,
    parent?: string,
): FullviewRow {
    const extras = partSummary(message.parts)
    const text = messagePreview(message)
    const suffix = [extras.join(" "), text].filter((item) => item.length > 0).join(" · ")
    return {
        id: `message:${index}`,
        kind: "message",
        index,
        label: `${parent ? "  " : ""}#${index + 1} ${message.role} · ${formatCount(
            messageChars(message),
        )}${suffix ? ` · ${suffix}` : ""}`,
        chars: messageChars(message),
        parent,
    }
}

export function buildRows(
    snapshot: FullviewSnapshot,
    expanded: ReadonlySet<string> = new Set(),
): FullviewRow[] {
    const rows: FullviewRow[] = [
        {
            id: "overview",
            kind: "overview",
            index: -1,
            label: "Overview",
            chars: snapshot.stats.totalChars,
        },
    ]

    rows.push({
        id: "system-header",
        kind: "system-header",
        index: -1,
        label: `System prompt · ${snapshot.system.length} part${snapshot.system.length === 1 ? "" : "s"}`,
        chars: snapshot.stats.systemChars,
    })
    snapshot.system.forEach((part, index) => {
        rows.push({
            id: `system:${index}`,
            kind: "system",
            index,
            label: systemLabel(part, index),
            chars: systemChars(part),
        })
    })

    rows.push({
        id: "tools-header",
        kind: "tools-header",
        index: -1,
        label: `Tools · ${snapshot.tools.length}`,
        chars: snapshot.stats.toolChars,
    })
    snapshot.tools.forEach((tool, index) => {
        rows.push({
            id: `tool:${index}`,
            kind: "tool",
            index,
            label: `${tool.name} · ${formatCount(toolChars(tool))}`,
            chars: toolChars(tool),
        })
    })

    rows.push({
        id: "messages-header",
        kind: "messages-header",
        index: -1,
        label: `Messages · ${snapshot.messages.length}`,
        chars: snapshot.stats.messageChars,
    })

    for (let index = 0; index < snapshot.messages.length; ) {
        const message = snapshot.messages[index]
        if (message.role === "assistant" && hasToolCall(message)) {
            const end = toolRunEnd(snapshot.messages, index)
            if (end - index > 1) {
                const groupID = `tool-group:${index}`
                const isExpanded = expanded.has(groupID)
                rows.push({
                    id: groupID,
                    kind: "tool-group",
                    index,
                    label: toolRunLabel(snapshot.messages, index, end, isExpanded),
                    chars: toolRunChars(snapshot.messages, index, end),
                    expanded: isExpanded,
                })
                if (isExpanded) {
                    for (let child = index; child < end; child++) {
                        rows.push(messageRow(snapshot.messages[child], child, groupID))
                    }
                }
                index = end
                continue
            }
        }
        rows.push(messageRow(message, index))
        index += 1
    }

    rows.push({
        id: "options",
        kind: "options",
        index: -1,
        label: "Request options",
        chars: snapshot.options.length,
    })
    rows.push({
        id: "meta",
        kind: "meta",
        index: -1,
        label: "Snapshot metadata",
        chars: 0,
    })

    return rows
}

function overview(snapshot: FullviewSnapshot): string {
    const stats = snapshot.stats
    const lines = [
        "CONTEXT OVERVIEW",
        SEPARATOR,
        `session    ${snapshot.sessionID}`,
        `agent      ${snapshot.agent || "-"}`,
        `model      ${snapshot.model.providerID}/${snapshot.model.modelID}${
            snapshot.model.variant ? ` (${snapshot.model.variant})` : ""
        }`,
        `captured   ${dateText(snapshot.capturedAt)}`,
        "",
        "COMPOSITION",
        SEPARATOR,
        `system     ${formatCount(stats.systemChars)} chars in ${stats.systemParts} part${
            stats.systemParts === 1 ? "" : "s"
        }`,
        `tools      ${formatCount(stats.toolChars)} chars in ${stats.toolCount} definition${
            stats.toolCount === 1 ? "" : "s"
        }`,
        `messages   ${formatCount(stats.messageChars)} chars in ${stats.messageCount} message${
            stats.messageCount === 1 ? "" : "s"
        }`,
        `request    ${formatCount(snapshot.options.length)} chars of options`,
        "",
        `prompt     ${formatCount(stats.totalChars)} chars · ~${formatCount(
            Math.round(stats.totalChars / 4),
        )} tokens`,
        "",
        "This is the exact context assembled for the last model request.",
        "It includes the system prompt, tool definitions, message history,",
        "tool calls and results, and generation options. Use ↑/↓ to browse,",
        "Space to fold tool runs, ctrl+d/u or PgDn/PgUp to scroll,",
        "r to refresh, Esc to go back.",
    ]
    return lines.join("\n")
}

function systemHeader(snapshot: FullviewSnapshot): string {
    const lines = [
        `SYSTEM PROMPT · ${snapshot.system.length} parts · ${formatCount(
            snapshot.stats.systemChars,
        )} chars`,
        SEPARATOR,
    ]
    snapshot.system.forEach((part, index) => {
        const meta = part.metadata ? ` · meta ${formatCount(part.metadata.length)}` : ""
        const cache = part.cache ? ` · cache ${part.cache}` : ""
        lines.push(
            `${String(index + 1).padStart(2, "0")}  ${formatCount(systemChars(part))}${meta}${cache}  ${preview(
                part.text,
                60,
            )}`,
        )
    })
    return lines.join("\n")
}

function system(snapshot: FullviewSnapshot, index: number): string {
    const part = snapshot.system[index]
    if (!part) return "System part not found."
    const lines = [
        `SYSTEM PART ${index + 1} / ${snapshot.system.length}`,
        SEPARATOR,
        `chars    ${formatCount(systemChars(part))}`,
    ]
    if (part.cache) lines.push(`cache    ${part.cache}`)
    if (part.metadata) {
        lines.push("metadata", SEPARATOR, metadataSummary(part.metadata))
    }
    lines.push("", "TEXT", SEPARATOR, part.text)
    return lines.join("\n")
}

function toolsHeader(snapshot: FullviewSnapshot): string {
    const lines = [
        `TOOLS · ${snapshot.tools.length} definitions · ${formatCount(
            snapshot.stats.toolChars,
        )} chars`,
        SEPARATOR,
    ]
    snapshot.tools.forEach((tool, index) => {
        lines.push(
            `${String(index + 1).padStart(2, "0")}  ${tool.name.padEnd(24)} ${formatCount(
                toolChars(tool),
            ).padStart(6)}  ${preview(tool.description, 48)}`,
        )
    })
    return lines.join("\n")
}

function tool(snapshot: FullviewSnapshot, index: number): string {
    const tool = snapshot.tools[index]
    if (!tool) return "Tool not found."
    return [
        `TOOL ${tool.name}`,
        SEPARATOR,
        `chars    ${formatCount(toolChars(tool))}`,
        "",
        "DESCRIPTION",
        SEPARATOR,
        tool.description,
        "",
        "INPUT SCHEMA",
        SEPARATOR,
        pretty(tool.input),
    ].join("\n")
}

function messagesHeader(snapshot: FullviewSnapshot): string {
    const roles = new Map<string, { count: number; chars: number }>()
    for (const message of snapshot.messages) {
        const current = roles.get(message.role) ?? { count: 0, chars: 0 }
        current.count += 1
        current.chars += messageChars(message)
        roles.set(message.role, current)
    }
    const lines = [
        `MESSAGES · ${snapshot.messages.length} · ${formatCount(
            snapshot.stats.messageChars,
        )} chars`,
        SEPARATOR,
    ]
    for (const [role, value] of roles) {
        lines.push(
            `${role.padEnd(12)} ${String(value.count).padStart(4)} messages  ${formatCount(
                value.chars,
            ).padStart(8)} chars`,
        )
    }
    return lines.join("\n")
}

function renderPart(part: FullviewPart): string {
    switch (part.type) {
        case "text": {
            const meta = part.metadata ? `\nmetadata ${metadataSummary(part.metadata)}` : ""
            return `[text]${meta}\n${part.text}`
        }
        case "reasoning":
            return `[reasoning]${part.encrypted ? " (encrypted)" : ""}\n${part.text}`
        case "tool-call":
            return [
                `[tool-call] ${part.namespace ? `${part.namespace}.` : ""}${part.name}`,
                `id ${part.id}${part.providerExecuted ? " · provider executed" : ""}`,
                pretty(part.input) || "(no input)",
            ].join("\n")
        case "tool-result":
            return [
                `[tool-result] ${part.namespace ? `${part.namespace}.` : ""}${part.name}`,
                `id ${part.id}`,
                pretty(part.result) || "(no result)",
            ].join("\n")
        case "media":
            return `[media] ${part.detail}`
        case "compaction":
            return [
                `[compaction] ${part.provider}${part.id ? ` · ${part.id}` : ""}`,
                part.encrypted ? "encrypted checkpoint" : "",
                part.text ?? "",
            ]
                .filter((line) => line.length > 0)
                .join("\n")
        case "effort":
            return `[effort] ${part.effort ?? "-"}${part.previous ? ` (previous ${part.previous})` : ""}`
        case "other":
            return `[${part.kind}]\n${pretty(part.value) || part.value}`
    }
}

function message(snapshot: FullviewSnapshot, index: number): string {
    const message = snapshot.messages[index]
    if (!message) return "Message not found."
    const lines = [
        `MESSAGE ${index + 1} / ${snapshot.messages.length}`,
        SEPARATOR,
        `role     ${message.role}`,
        `chars    ${formatCount(messageChars(message))}`,
    ]
    if (message.metadata) {
        lines.push("metadata", SEPARATOR, metadataSummary(message.metadata))
    }
    message.parts.forEach((part, partIndex) => {
        lines.push("", `PART ${partIndex + 1} / ${message.parts.length}`, SEPARATOR)
        lines.push(renderPart(part))
    })
    return lines.join("\n")
}

function toolGroup(snapshot: FullviewSnapshot, row: FullviewRow): string {
    const start = row.index
    const end = toolRunEnd(snapshot.messages, start)
    const run = snapshot.messages.slice(start, end)
    const counts = new Map<string, number>()
    let calls = 0
    let results = 0
    for (const message of run) {
        if (message.role === "tool") results += 1
        for (const part of message.parts) {
            if (part.type !== "tool-call") continue
            calls += 1
            counts.set(part.name, (counts.get(part.name) ?? 0) + 1)
        }
    }
    const lines = [
        `TOOL RUN · messages ${start + 1}–${end}`,
        SEPARATOR,
        `messages  ${run.length}`,
        `calls     ${calls}`,
        `results   ${results}`,
        `chars     ${formatCount(toolRunChars(snapshot.messages, start, end))}`,
        "",
        "TOOLS",
        SEPARATOR,
        ...[...counts].map(([name, count]) => `${name.padEnd(28)} ${count}`),
        "",
        row.expanded
            ? "Expanded. Enter or Space collapses this run."
            : "Collapsed. Enter or Space expands this run.",
    ]
    return lines.join("\n")
}

function options(snapshot: FullviewSnapshot): string {
    const text = pretty(snapshot.options)
    return [`REQUEST OPTIONS`, SEPARATOR, text || "(none)"].join("\n")
}

function meta(snapshot: FullviewSnapshot): string {
    return [
        "SNAPSHOT METADATA",
        SEPARATOR,
        `session    ${snapshot.sessionID}`,
        `captured   ${dateText(snapshot.capturedAt)}`,
        `agent      ${snapshot.agent || "-"}`,
        `model      ${snapshot.model.providerID}/${snapshot.model.modelID}${
            snapshot.model.variant ? ` (${snapshot.model.variant})` : ""
        }`,
        `system     ${snapshot.stats.systemParts}`,
        `tools      ${snapshot.stats.toolCount}`,
        `messages   ${snapshot.stats.messageCount}`,
        `chars      ${formatCount(snapshot.stats.totalChars)}`,
        "",
        "Snapshots are held by the server plugin and captured before each",
        "model request. They are kept in memory and disappear on restart.",
    ].join("\n")
}

export function renderRow(snapshot: FullviewSnapshot, row: FullviewRow): string {
    switch (row.kind) {
        case "overview":
            return overview(snapshot)
        case "system-header":
            return systemHeader(snapshot)
        case "system":
            return system(snapshot, row.index)
        case "tools-header":
            return toolsHeader(snapshot)
        case "tool":
            return tool(snapshot, row.index)
        case "messages-header":
            return messagesHeader(snapshot)
        case "message":
            return message(snapshot, row.index)
        case "tool-group":
            return toolGroup(snapshot, row)
        case "options":
            return options(snapshot)
        case "meta":
            return meta(snapshot)
    }
}
