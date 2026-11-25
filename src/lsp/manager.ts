import { readFile, stat } from "node:fs/promises"
import { extname } from "node:path"
import { LspClient } from "./client"
import { detectProject, familyFor, rootForFile, type Family, type LspScope } from "./project"
import { resolveServer } from "./servers"
import { LspError, LIMITS, type DiagnosticsResult, type FileDiagnostic } from "./types"
import { pathKey } from "./uri"
import { pruneWorkspaces, workspaceKey } from "./workspace"

const JDT_UNRESOLVED = /^The type (?:java|javax|jdk)\.[\w$.]+ cannot be resolved/
const JDT_REASON = "The JDT classpath and JDK are not resolved yet; retry with a larger wait."
const DRIVER_ARGUMENT = /^Invalid argument '.+' not allowed with/
const CLANGD_FLAGS_REASON = "clangd parses this file as C because compile_flags.txt applies to every file. Map it in compile_commands.json or add -xc++-header to compile_flags.txt."
const SCAN_CACHE = 60_000
const WARM_FILE_BYTES = 256 * 1024
const SHARED_MANAGER = Symbol.for("nextcode.lsp.manager")

export function sharedLspManager(): LspManager {
    const service = globalThis as typeof globalThis & { [SHARED_MANAGER]?: LspManager }
    return service[SHARED_MANAGER] ??= new LspManager()
}

interface ProjectState {
    readonly key: string
    readonly root: string
    readonly family: Family
    client?: LspClient
    status: "idle" | "starting" | "ready" | "failed" | "stopping"
    error?: LspError
    probe?: Promise<LspError | undefined>
    starting?: Promise<LspClient | undefined>
    stopping?: Promise<void>
    retryAt: number
    used: number
    jobs: number
    queue: Promise<unknown>
}

export interface DiagnoseInput {
    readonly paths: readonly string[]
    readonly scope: LspScope
    readonly wait: number
    readonly startup?: number
    readonly install: boolean
}

export interface DiagnoseOutput {
    readonly files: FileDiagnostic[]
    readonly projects: { root: string; server: string; status: string; error?: string }[]
}

export class LspManager {
    private readonly projects = new Map<string, ProjectState>()
    private readonly discoveries = new Map<string, { expires: number; result: ReturnType<typeof detectProject> }>()
    private prunedAt = 0

    constructor() {
        setInterval(() => this.sweep(), SCAN_CACHE).unref()
    }

    async diagnose(input: DiagnoseInput): Promise<DiagnoseOutput> {
        const found = new Map<string, FileDiagnostic>()
        const grouped = new Map<string, { root: string; family: Family; paths: string[] }>()
        for (const path of input.paths.slice(0, LIMITS.files)) {
            const family = familyFor(path)
            if (!family) {
                found.set(path, { path, phase: "unavailable", diagnostics: [], reason: `Unsupported file type: ${extname(path) || path}` })
                continue
            }
            const root = await rootForFile(path, input.scope)
            const key = this.key(root, family)
            const entry = grouped.get(key) ?? { root, family, paths: [] }
            entry.paths.push(path)
            grouped.set(key, entry)
        }
        const results = await Promise.all([...grouped.values()].map(({ root, family, paths }) => {
            const state = this.project(root, family)
            return this.enqueue(state, () => this.runProject(state, paths, input))
        }))
        for (const { files } of results) {
            for (const file of files) found.set(file.path, file)
        }
        this.sweep()
        this.pruneJavaWorkspaces()
        return {
            files: input.paths.slice(0, LIMITS.files).flatMap((path) => found.get(path) ?? []),
            projects: results.map(({ project }) => project),
        }
    }

    async warm(paths: readonly string[], scope: LspScope): Promise<void> {
        await Promise.allSettled(paths.slice(0, LIMITS.files).map(async (path) => {
            const family = familyFor(path)
            if (family) await this.prewarm(await rootForFile(path, scope), family)
        }))
        this.sweep()
    }

    async warmProject(root: string): Promise<void> {
        const key = pathKey(root)
        let discovery = this.discoveries.get(key)
        if (!discovery || discovery.expires <= Date.now()) {
            discovery = { expires: Date.now() + SCAN_CACHE, result: detectProject(root) }
            this.discoveries.set(key, discovery)
        }
        const detected = await discovery.result
        await Promise.allSettled([...detected].map(([family, sample]) => this.prewarm(root, family, sample)))
        this.sweep()
    }

    async requiresInstall(paths: readonly string[], scope: LspScope): Promise<string | undefined> {
        const seen = new Set<string>()
        for (const path of paths.slice(0, LIMITS.files)) {
            const family = familyFor(path)
            if (!family) continue
            const root = await rootForFile(path, scope)
            const key = this.key(root, family)
            if (seen.has(key)) continue
            seen.add(key)
            const state = this.project(root, family)
            void this.start(state, false)
            const error = (await state.probe) ?? state.error
            if (error?.code === "MISSING_SERVER") return error.message
        }
        return undefined
    }

    status(workspace: string): { root: string; family: string; server?: string; status: string; error?: string; documents: number }[] {
        return [...this.projects.values()].filter((state) => pathKey(state.root) === pathKey(workspace)).map((state) => ({
            root: state.root,
            family: state.family,
            server: state.client?.spec.name,
            status: state.status === "ready" && state.client?.crashed ? "idle" : state.status,
            error: state.error?.message,
            documents: state.client?.documents.size ?? 0,
        }))
    }

    private key(root: string, family: Family): string {
        return `${family}:${pathKey(root)}`
    }

    private project(root: string, family: Family): ProjectState {
        const key = this.key(root, family)
        const existing = this.projects.get(key)
        if (existing) return existing
        const state: ProjectState = { key, root, family, status: "idle", retryAt: 0, used: Date.now(), jobs: 0, queue: Promise.resolve() }
        this.projects.set(key, state)
        return state
    }

    private enqueue<T>(state: ProjectState, run: () => Promise<T>): Promise<T> {
        state.jobs++
        const job = state.queue.then(run).finally(() => {
            state.jobs--
            state.used = Date.now()
        })
        state.queue = job.catch(() => undefined)
        return job
    }

    private async runProject(state: ProjectState, paths: readonly string[], input: DiagnoseInput): Promise<{ files: FileDiagnostic[]; project: DiagnoseOutput["projects"][number] }> {
        const files: FileDiagnostic[] = []
        const client = await this.startWithin(state, input.install, input.startup ?? Math.max(input.wait, 1200))
        if (!client) {
            const reason = state.status === "failed" ? state.error?.message ?? "Language server could not start." : "Language server is still starting."
            for (const path of paths) {
                files.push({ path, phase: state.status === "failed" ? "unavailable" : "pending", diagnostics: [], reason })
            }
            return { files, project: { root: state.root, server: state.family, status: state.status, ...(state.error ? { error: state.error.message } : {}) } }
        }
        const deadline = Date.now() + Math.max(0, Math.min(input.wait, LIMITS.maxWait))
        for (const raw of paths) {
            let text: string
            try {
                text = await readFile(raw, "utf8")
            } catch {
                files.push({ path: raw, phase: "unavailable", diagnostics: [], reason: "File could not be read." })
                continue
            }
            const path = raw
            try {
                await client.sync(path, text)
                const result = this.checkFamily(state, await client.diagnostics(path, Math.max(0, deadline - Date.now())))
                if (client.crashed) throw new LspError("EXIT", "Language server exited.")
                files.push({ path, phase: result.phase, diagnostics: result.diagnostics, checkedAt: result.checkedAt, reason: result.reason })
            } catch (error) {
                if (error instanceof LspError && error.code === "EXIT") {
                    files.push({ path, phase: "pending", diagnostics: [], reason: "Language server exited; restarting." })
                    void this.stop(state)
                    continue
                }
                files.push({ path, phase: "unavailable", diagnostics: [], reason: error instanceof Error ? error.message : String(error) })
            }
        }
        return { files, project: { root: state.root, server: client.spec.name, status: state.status } }
    }

    private checkFamily(state: ProjectState, result: DiagnosticsResult): DiagnosticsResult {
        if (result.phase !== "available" || !result.diagnostics.length) return result
        if (state.family === "java" && result.diagnostics.some((diagnostic) => JDT_UNRESOLVED.test(diagnostic.message))) {
            return { phase: "pending", diagnostics: [], reason: JDT_REASON }
        }
        if (state.family === "c") {
            const driver = result.diagnostics.filter((diagnostic) => DRIVER_ARGUMENT.test(diagnostic.message))
            if (driver.length === result.diagnostics.length) return { phase: "unavailable", diagnostics: [], reason: CLANGD_FLAGS_REASON }
        }
        return result
    }

    private async prewarm(root: string, family: Family, sample?: string): Promise<void> {
        const state = this.project(root, family)
        const client = await this.start(state, false)
        if (!client || !sample || state.jobs || client.documents.size) return
        await this.enqueue(state, async () => {
            const info = await stat(sample)
            if (info.isFile() && info.size <= WARM_FILE_BYTES) await client.sync(sample, await readFile(sample, "utf8"))
        })
    }

    private async startWithin(state: ProjectState, install: boolean, budget: number): Promise<LspClient | undefined> {
        const promise = this.start(state, install)
        return new Promise<LspClient | undefined>((resolve) => {
            const ready = () => state.status === "ready" && !state.client?.crashed ? state.client : undefined
            const timer = setTimeout(() => resolve(ready()), Math.max(0, budget))
            promise.then((client) => {
                clearTimeout(timer)
                resolve(client ?? ready())
            }, () => {
                clearTimeout(timer)
                resolve(ready())
            })
        })
    }

    private async start(state: ProjectState, install: boolean): Promise<LspClient | undefined> {
        state.used = Date.now()
        if (state.stopping || state.client?.crashed) {
            await this.stop(state)
        }
        if (state.client) return state.client
        if (state.starting) {
            const client = await state.starting
            if (client || !install || state.error?.code !== "MISSING_SERVER") return client
            return this.start(state, true)
        }
        if (Date.now() < state.retryAt && !(install && state.error?.code === "MISSING_SERVER")) return undefined
        state.status = "starting"
        state.error = undefined
        state.retryAt = 0
        const resolved = resolveServer(state.family, state.root, { install })
        if (!install) state.probe = resolved.then(() => undefined, (error: unknown) => this.toError(error))
        state.starting = this.launch(state, resolved).finally(() => {
            state.starting = undefined
            state.probe = undefined
            state.used = Date.now()
        })
        return state.starting
    }

    private async launch(state: ProjectState, resolving: ReturnType<typeof resolveServer>): Promise<LspClient | undefined> {
        try {
            const resolved = await resolving
            const client = await LspClient.start(resolved.spec, state.root)
            state.client = client
            state.status = "ready"
            return client
        } catch (error) {
            state.status = "failed"
            state.error = this.toError(error)
            state.retryAt = Date.now() + (state.error.code === "MISSING_RUNTIME" ? 300_000 : 20_000)
            return undefined
        }
    }

    private toError(error: unknown): LspError {
        return error instanceof LspError ? error : new LspError("START", error instanceof Error ? error.message : String(error))
    }

    private stop(state: ProjectState): Promise<void> | undefined {
        if (state.stopping || !state.client) return state.stopping
        state.status = "stopping"
        state.stopping = state.client.stop().then(() => {
            state.client = undefined
            state.stopping = undefined
            state.status = "idle"
        })
        return state.stopping
    }

    private sweep(): void {
        const now = Date.now()
        for (const [key, discovery] of this.discoveries) {
            if (discovery.expires <= now) this.discoveries.delete(key)
        }
        const ready: ProjectState[] = []
        let retained = 0
        for (const state of this.projects.values()) {
            if (state.starting || state.stopping) continue
            if (!state.jobs && now - state.used >= LIMITS.idle) {
                if (state.client) void this.stop(state)
                else this.projects.delete(state.key)
            } else if (state.client) {
                retained++
                if (!state.jobs) ready.push(state)
            }
        }
        if (retained > LIMITS.servers) {
            ready.sort((a, b) => a.used - b.used)
            for (const state of ready.slice(0, retained - LIMITS.servers)) void this.stop(state)
        }
    }

    private pruneJavaWorkspaces(): void {
        const now = Date.now()
        if (now < this.prunedAt + LIMITS.workspaceStale) return
        this.prunedAt = now
        const active = new Set([...this.projects.values()]
            .filter((state) => state.family === "java" && (state.client || state.starting))
            .map((state) => workspaceKey(state.root)))
        void pruneWorkspaces(active).catch(() => undefined)
    }
}
