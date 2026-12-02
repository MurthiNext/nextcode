/** @jsxImportSource @opentui/solid */
import { usePlugin } from "@opencode/plugin/tui"
import type { SelectRenderable, ScrollBoxRenderable } from "@opentui/core"
import { Show, createEffect, createMemo, createResource, createSignal, onMount } from "solid-js"
import { formatCount } from "../usage"
import { loadSnapshot } from "./client"
import { buildRows, renderRow, type FullviewRow } from "./model"
import type { FullviewSnapshot } from "./types"

function errorText(error: unknown): string {
    if (error instanceof Error) return error.message
    if (typeof error === "string") return error
    if (error && typeof error === "object") {
        const value = error as { message?: unknown; type?: unknown }
        if (typeof value.message === "string") return value.message
        if (typeof value.type === "string") return value.type
        try {
            return JSON.stringify(error)
        } catch {
            return String(error)
        }
    }
    return String(error)
}

function EmptyState(props: { message: string; detail?: string; tone?: "info" | "warning" | "error" }) {
    const theme = usePlugin().theme
    const tone = () => {
        if (props.tone === "error") return theme.text.feedback.error.base
        if (props.tone === "warning") return theme.text.feedback.warning.base
        return theme.text.feedback.info.base
    }
    return (
        <box flexDirection="column" padding={1} gap={1}>
            <text fg={tone()} wrapMode="word">
                {props.message}
            </text>
            <Show when={props.detail}>
                <text fg={theme.text.muted} wrapMode="word">
                    {props.detail}
                </text>
            </Show>
        </box>
    )
}

function rowOption(row: FullviewRow) {
    return { name: row.label, description: "", value: row.id }
}

export function FullviewPage(props: { sessionID?: string }) {
    const context = usePlugin()
    const theme = context.theme
    const [selected, setSelected] = createSignal(0)
    const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set())
    let list: SelectRenderable | undefined
    let content: ScrollBoxRenderable | undefined

    const [snapshot, { refetch }] = createResource(
        () => props.sessionID,
        (sessionID) => loadSnapshot(context, sessionID),
    )

    const rows = createMemo(() => {
        const current = snapshot()
        return current ? buildRows(current, expanded()) : []
    })
    const options = createMemo(() => rows().map(rowOption))
    const currentRow = createMemo(() => rows()[selected()])
    const currentContent = createMemo(() => {
        const current = snapshot()
        const row = currentRow()
        return current && row ? renderRow(current, row) : ""
    })

    const toggleRow = (mode: "toggle" | "expand" | "collapse" = "toggle") => {
        const row = currentRow()
        if (!row) return
        const id = row.kind === "tool-group" ? row.id : mode === "toggle" ? undefined : row.parent
        if (!id) return
        const next = new Set(expanded())
        const open = mode === "expand" ? true : mode === "collapse" ? false : !next.has(id)
        if (open) next.add(id)
        else next.delete(id)
        setExpanded(next)
        queueMicrotask(() => {
            const index = rows().findIndex((item) => item.id === id)
            if (index >= 0) setSelected(index)
        })
    }

    createEffect(() => {
        const count = rows().length
        if (count === 0) return
        if (selected() >= count) setSelected(count - 1)
    })

    createEffect(() => {
        currentContent()
        const box = content
        if (box) box.scrollTop = 0
    })

    onMount(() => list?.focus())

    const close = () => {
        if (props.sessionID) {
            context.ui.router.navigate({ type: "session", sessionID: props.sessionID })
            return
        }
        context.ui.router.navigate({ type: "home" })
    }

    context.keymap.layer(() => ({
        mode: "global",
        priority: 20,
        commands: [
            {
                id: "nextcode.fullview.close",
                title: "Close context view",
                bind: "escape",
                run: close,
            },
            {
                id: "nextcode.fullview.close.q",
                title: "Close context view",
                bind: "q",
                run: close,
            },
            {
                id: "nextcode.fullview.scroll.down",
                title: "Scroll context down",
                bind: "ctrl+d",
                run: () => content?.scrollBy(10),
            },
            {
                id: "nextcode.fullview.scroll.up",
                title: "Scroll context up",
                bind: "ctrl+u",
                run: () => content?.scrollBy(-10),
            },
            {
                id: "nextcode.fullview.scroll.page-down",
                title: "Scroll context page down",
                bind: "ctrl+f",
                run: () => content?.scrollBy(24),
            },
            {
                id: "nextcode.fullview.scroll.page-up",
                title: "Scroll context page up",
                bind: "ctrl+b",
                run: () => content?.scrollBy(-24),
            },
            {
                id: "nextcode.fullview.scroll.page-down.key",
                title: "Scroll context page down",
                bind: "pagedown",
                run: () => content?.scrollBy(24),
            },
            {
                id: "nextcode.fullview.scroll.page-up.key",
                title: "Scroll context page up",
                bind: "pageup",
                run: () => content?.scrollBy(-24),
            },
            {
                id: "nextcode.fullview.toggle",
                title: "Toggle tool run",
                bind: "space",
                run: () => toggleRow(),
            },
            {
                id: "nextcode.fullview.expand",
                title: "Expand tool run",
                bind: "right",
                run: () => toggleRow("expand"),
            },
            {
                id: "nextcode.fullview.collapse",
                title: "Collapse tool run",
                bind: "left",
                run: () => toggleRow("collapse"),
            },
            {
                id: "nextcode.fullview.refresh",
                title: "Refresh context snapshot",
                bind: "r",
                run: () => {
                    setSelected(0)
                    refetch()
                },
            },
        ],
    }))

    const title = () => {
        const sessionID = props.sessionID
        if (!sessionID) return ""
        return context.data.session.get(sessionID)?.title ?? sessionID
    }

    const subtitle = () => {
        const current = snapshot()
        if (!current) return ""
        return (
            `${current.agent || "-"} · ${current.model.providerID}/${current.model.modelID}` +
            ` · ${formatCount(current.stats.totalChars)} chars`
        )
    }

    const colors = {
        background: theme.background.base,
        panel: theme.background.raised.base,
        selected: theme.background.raised.max,
        text: theme.text.base,
        muted: theme.text.muted,
        faint: theme.text.faint,
        border: theme.border.base,
        accent: theme.text.action.primary.base,
        system: theme.syntax.type,
        tool: theme.syntax.function,
        group: theme.syntax.keyword,
        user: theme.text.feedback.info.base,
        assistant: theme.text.action.primary.base,
        success: theme.text.feedback.success.base,
        warning: theme.text.feedback.warning.base,
        options: theme.syntax.string,
        meta: theme.syntax.comment,
        number: theme.syntax.number,
        scrollbar: theme.scrollbar.base,
    }

    const contentAccent = () => {
        const row = currentRow()
        const current = snapshot()
        if (!row) return colors.accent
        switch (row.kind) {
            case "system":
            case "system-header":
                return colors.system
            case "tool":
            case "tools-header":
                return colors.tool
            case "tool-group":
                return colors.group
            case "message": {
                const message = current?.messages[row.index]
                switch (message?.role) {
                    case "user":
                        return colors.user
                    case "assistant":
                        return colors.assistant
                    case "tool":
                        return colors.tool
                    case "system":
                        return colors.warning
                    default:
                        return colors.text
                }
            }
            case "options":
                return colors.options
            case "meta":
                return colors.meta
            default:
                return colors.accent
        }
    }

    const contentHead = () => {
        const text = currentContent()
        const newline = text.indexOf("\n")
        return newline < 0
            ? { head: text, body: "" }
            : { head: text.slice(0, newline), body: text.slice(newline) }
    }

    return (
        <box
            flexDirection="column"
            width="100%"
            height="100%"
            minHeight={0}
            overflow="hidden"
            backgroundColor={colors.background}
        >
            <box
                flexShrink={0}
                flexDirection="row"
                justifyContent="space-between"
                paddingX={1}
                paddingY={0}
                backgroundColor={colors.panel}
                border={["bottom"]}
                borderColor={colors.accent}
            >
                <text fg={colors.text}>
                    <span style={{ fg: colors.accent }}>◆</span>
                    <b style={{ fg: colors.text }}> Context</b>
                    <span style={{ fg: colors.muted }}> {title()}</span>
                </text>
                <text>
                    <span style={{ fg: colors.success }}>●</span>
                    <span style={{ fg: colors.faint }}> {subtitle()}</span>
                </text>
            </box>

            <Show
                when={snapshot.error === undefined}
                fallback={
                    <EmptyState
                        message="Could not read the context snapshot."
                        detail={errorText(snapshot.error)}
                        tone="error"
                    />
                }
            >
                <Show
                    when={!snapshot.loading || snapshot() !== undefined}
                    fallback={<EmptyState message="Loading context…" />}
                >
                    <Show
                        when={snapshot()}
                        fallback={
                            <EmptyState
                                message="No context snapshot captured for this session yet."
                                detail="A snapshot is recorded before each model request. Send a message, then press r to refresh."
                                tone="warning"
                            />
                        }
                    >
                        {(current: () => FullviewSnapshot) => (
                            <box
                                flexDirection="row"
                                flexGrow={1}
                                flexShrink={1}
                                flexBasis={0}
                                minHeight={0}
                                overflow="hidden"
                                gap={1}
                                padding={1}
                            >
                                <box
                                    width={38}
                                    height="100%"
                                    flexShrink={0}
                                    border
                                    borderColor={colors.border}
                                    title="Sections"
                                    titleColor={colors.accent}
                                    backgroundColor={colors.panel}
                                >
                                    <select
                                        ref={(value) => {
                                            list = value
                                        }}
                                        options={options()}
                                        selectedIndex={selected()}
                                        focused
                                        flexGrow={1}
                                        flexShrink={1}
                                        minHeight={0}
                                        itemSpacing={0}
                                        showDescription={false}
                                        showScrollIndicator
                                        wrapSelection={false}
                                        backgroundColor={colors.panel}
                                        textColor={colors.muted}
                                        focusedBackgroundColor={colors.panel}
                                        focusedTextColor={colors.text}
                                        selectedBackgroundColor={colors.selected}
                                        selectedTextColor={colors.accent}
                                        onChange={(index) => setSelected(index)}
                                        onSelect={() => toggleRow()}
                                    />
                                </box>
                                <scrollbox
                                    ref={(value) => {
                                        content = value
                                    }}
                                    flexGrow={1}
                                    flexShrink={1}
                                    flexBasis={0}
                                    minHeight={0}
                                    overflow="hidden"
                                    border
                                    borderColor={colors.border}
                                    title={currentRow()?.label ?? "Content"}
                                    titleColor={contentAccent()}
                                    backgroundColor={colors.background}
                                    scrollY
                                    scrollX={false}
                                    viewportCulling
                                    scrollbarOptions={{
                                        trackOptions: {
                                            backgroundColor: colors.background,
                                            foregroundColor: colors.scrollbar,
                                        },
                                    }}
                                >
                                    <text wrapMode="word">
                                        <span style={{ fg: contentAccent() }}>
                                            <b>{contentHead().head}</b>
                                        </span>
                                        <span style={{ fg: colors.text }}>{contentHead().body}</span>
                                    </text>
                                </scrollbox>
                            </box>
                        )}
                    </Show>
                </Show>
            </Show>

            <box
                flexShrink={0}
                flexDirection="row"
                justifyContent="space-between"
                paddingX={1}
                backgroundColor={colors.panel}
                border={["top"]}
                borderColor={colors.border}
            >
                <text fg={colors.faint}>
                    ↑/↓ select · space fold · ctrl+d/u scroll · r refresh · esc back
                </text>
                <Show when={snapshot()}>
                    {(current: () => FullviewSnapshot) => (
                        <text>
                            <span style={{ fg: colors.system }}>
                                {current().stats.systemParts} system
                            </span>
                            <span style={{ fg: colors.faint }}> · </span>
                            <span style={{ fg: colors.tool }}>
                                {current().stats.toolCount} tools
                            </span>
                            <span style={{ fg: colors.faint }}> · </span>
                            <span style={{ fg: colors.user }}>
                                {current().stats.messageCount} messages
                            </span>
                            <span style={{ fg: colors.faint }}> · </span>
                            <span style={{ fg: colors.number }}>
                                ~{formatCount(Math.round(current().stats.totalChars / 4))} tokens
                            </span>
                        </text>
                    )}
                </Show>
            </box>
        </box>
    )
}
