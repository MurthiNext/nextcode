/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import { FullviewPage } from "./FullviewPage"

export const FULLVIEW_ROUTE = "nextcode.fullview"

export function registerFullviewTui(
    context: Plugin.Context,
    sessionID: () => string | undefined,
) {
    const unregister = context.ui.router.register({
        name: FULLVIEW_ROUTE,
        render: ({ data }) => (
            <FullviewPage
                sessionID={typeof data?.sessionID === "string" ? data.sessionID : undefined}
            />
        ),
    })

    context.keymap.layer(() => ({
        mode: "global",
        priority: 10,
        commands: [
            {
                id: "nextcode.fullview.open",
                title: "View full context",
                description: "Inspect the system prompt, tools, messages and request options",
                group: "Session",
                palette: true,
                slash: { name: "fullview" },
                run: () => {
                    const id = sessionID()
                    if (!id) {
                        context.ui.toast.show({
                            title: "Context",
                            message: "Open a session first.",
                            variant: "warning",
                        })
                        return
                    }
                    context.ui.router.navigate({
                        type: "plugin",
                        name: FULLVIEW_ROUTE,
                        data: { sessionID: id },
                    })
                },
            },
        ],
    }))

    return unregister
}
