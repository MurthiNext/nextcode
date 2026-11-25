import type { Plugin } from "@opencode/plugin"
import { readFile } from "node:fs/promises"
import { isAbsolute, resolve } from "node:path"
import { editsFromTool, isEditTool } from "./changes"
import config from "./config/lsp.json"
import { formatFile, relativeLabel } from "./format"
import { sharedLspManager } from "./manager"
import { familyFor, workspaceRoot, type LspScope } from "./project"
import { assertInstallAllowed, registerLspTool } from "./tool"
import { pathKey } from "./uri"

const LSP_GUIDANCE = `# lsp
Edits to Java, Python, JS/TS/TSX and C/C++ are checked by a persistent language server; its errors are attached to the edit result.
- A server only starts when its runtime already exists locally: JDK ${config.java.jdk.feature}+ for Java, Python 3 for pyright, Node.js 18+ for JS/TS; C/C++ uses clangd and needs no extra runtime. Runtimes are never downloaded.
- Use the lsp tool (action diagnostics) to wait out a cold start or Java indexing, or to confirm that a fix cleared earlier errors.
- Java and C++ projects may need wait near the maximum on the first check because indexing is slow.
- Only errors are reported automatically. Set warnings when warnings matter.
- A pending check is not a passing check; do not claim the code is correct before it finishes.
- Builds and tests remain the authority for runtime behaviour.`

interface SessionState {
    readonly paths: Set<string>
    readonly stale: Map<string, number>
    readonly reported: Map<string, string>
    readonly noted: Set<string>
}

export interface LspOptions {
    readonly install: boolean
    readonly warnings: boolean
}

export function lspOptions(options: Readonly<Record<string, unknown>>): LspOptions {
    return { install: options.install !== false, warnings: options.warnings === true }
}

export async function registerLsp(context: Plugin.Context, options: LspOptions): Promise<() => Promise<void>> {
    const manager = sharedLspManager()
    const controller = new AbortController()
    const sessions = new Map<string, SessionState>()
    const prepared = new Map<string, string[]>()
    const state = (sessionID: string): SessionState => {
        const existing = sessions.get(sessionID)
        if (existing) return existing
        const created: SessionState = { paths: new Set<string>(), stale: new Map<string, number>(), reported: new Map<string, string>(), noted: new Set<string>() }
        sessions.set(sessionID, created)
        if (sessions.size > 64) sessions.delete(sessions.keys().next().value!)
        return created
    }
    const scopeOf = async (sessionID: string): Promise<LspScope> => {
        const session = await context.session.get({ sessionID })
        const { directory } = session.location
        const project = context.location.project
        const checkout = session.projectID === project.id && project.id !== "global" ? project.directory : undefined
        return { directory, workspace: await workspaceRoot(directory, checkout) }
    }
    const absolute = (directory: string) => (path: string) => isAbsolute(path) ? path : resolve(directory, path)

    const prompt = await context.session.hook("prompt", ({ sessionID }) => {
        void scopeOf(sessionID).then((scope) => {
            if (!controller.signal.aborted) return manager.warmProject(scope.workspace)
        }).catch(() => undefined)
    })

    const before = await context.tool.hook("execute.before", (event) => {
        if (!isEditTool(event.tool)) return
        const { paths } = editsFromTool(event.tool, event.input, undefined)
        if (!paths.length) return
        prepared.set(event.id, paths)
        if (prepared.size > 256) prepared.delete(prepared.keys().next().value!)
        void scopeOf(event.sessionID).then((scope) => {
            if (!controller.signal.aborted) return manager.warm(paths.map(absolute(scope.directory)), scope)
        }).catch(() => undefined)
    })

    const after = await context.tool.hook("execute.after", async (event) => {
        const earlier = prepared.get(event.id)
        prepared.delete(event.id)
        if (!isEditTool(event.tool) || event.status !== "completed") return
        const { paths } = editsFromTool(event.tool, event.input, event.result?.output)
        const targets = paths.length ? paths : earlier ?? []
        if (!targets.length) return
        const scope = await scopeOf(event.sessionID).catch(() => undefined)
        if (!scope) return
        const { directory } = scope
        const supported = targets.map(absolute(directory)).filter((path) => familyFor(path))
        if (!supported.length) return
        const session = state(event.sessionID)
        for (const path of supported) session.paths.add(path)
        const reason = options.install ? await manager.requiresInstall(supported, scope).catch(() => undefined) : undefined
        const allowed = reason ? await assertInstallAllowed(context, event, reason) : false
        const result = await manager.diagnose({ paths: supported, scope, wait: 1500, startup: 1200, install: allowed })
        const blocks: string[] = []
        const cleared: string[] = []
        const fresh: string[] = []
        for (const file of result.files) {
            if (file.phase === "available") {
                session.stale.delete(file.path)
                session.noted.delete(file.path)
            } else {
                session.stale.set(file.path, Date.now())
                if (file.phase === "pending") {
                    if (!session.noted.has(file.path)) fresh.push(file.path)
                    continue
                }
            }
            const text = await readFile(file.path, "utf8").catch(() => undefined)
            const block = formatFile(file, { root: directory, warnings: options.warnings, text })
            if (!block) {
                if (file.phase === "available" && session.reported.delete(file.path)) cleared.push(relativeLabel(file.path, directory))
                continue
            }
            if (session.reported.get(file.path) === block) continue
            session.reported.set(file.path, block)
            blocks.push(block)
        }
        const notes: string[] = []
        if (cleared.length) notes.push(`${cleared.join(", ")}: no errors reported now.`)
        if (fresh.length) {
            for (const path of fresh) session.noted.add(path)
            const labels = fresh.slice(0, 4).map((path) => relativeLabel(path, directory))
            notes.push(`analysis pending: ${labels.join(", ")}${fresh.length > 4 ? ` (+${fresh.length - 4} more)` : ""} — results will follow`)
        }
        if (result.files.some((file) => file.phase === "stale")) notes.push("Some diagnostics are older than the current file; the lsp tool can refresh them.")
        if (!blocks.length && !notes.length) return
        append(event.result, [`# lsp diagnostics`, ...blocks, ...notes].join("\n"))
    })

    const guidance = await context.session.hook("context", async (event) => {
        const session = sessions.get(event.sessionID)
        const entries = [...(session?.stale ?? new Map<string, number>())]
        const paths = entries.filter(([, since]) => Date.now() - since < 5 * 60 * 1000).map(([path]) => path)
        let body = ""
        if (paths.length) {
            const scope = await scopeOf(event.sessionID).catch(() => undefined)
            if (scope) {
                const result = await manager.diagnose({ paths, scope, wait: 1500, startup: 600, install: false })
                const blocks: string[] = []
                for (const file of result.files) {
                    if (file.phase !== "pending") session?.stale.delete(file.path)
                    if (file.phase === "pending") continue
                    const text = await readFile(file.path, "utf8").catch(() => undefined)
                    const block = formatFile(file, { root: scope.directory, warnings: options.warnings, text })
                    if (block) blocks.push(block)
                }
                if (blocks.length) body = `# lsp follow-up\n${blocks.join("\n")}`
            }
        }
        event.system.push({ type: "text", text: body ? `${LSP_GUIDANCE}\n\n${body}` : LSP_GUIDANCE })
    })

    const tool = await registerLspTool(context, {
        manager,
        scope: scopeOf,
        tracked: (sessionID) => [...(sessions.get(sessionID)?.paths ?? [])],
        track: (sessionID, trackedDirectory, paths) => {
            const session = state(sessionID)
            for (const path of paths) session.paths.add(isAbsolute(path) ? path : resolve(trackedDirectory, path))
        },
        install: options.install,
    })

    void (async () => {
        try {
            for await (const event of context.event.subscribe({ signal: controller.signal })) {
                if (event.type !== "filesystem.changed" || event.data.event === "unlink") continue
                const changed = pathKey(resolve(event.data.file))
                for (const session of sessions.values()) {
                    for (const path of session.paths) {
                        if (pathKey(path) === changed) session.stale.set(path, Date.now())
                    }
                }
            }
        } catch {
            // The subscription ends with the plugin.
        }
    })()

    return async () => {
        controller.abort()
        await Promise.allSettled([prompt.dispose(), before.dispose(), after.dispose(), guidance.dispose(), tool()])
    }
}

function append(result: { content?: string | readonly { type: string; text?: string }[] } | undefined, text: string): void {
    if (!result || !text) return
    if (typeof result.content === "string") {
        result.content = `${result.content}\n\n${text}`
        return
    }
    if (Array.isArray(result.content)) {
        result.content = [...result.content, { type: "text", text }]
        return
    }
    result.content = text
}
