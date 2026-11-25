import { opendir, realpath } from "node:fs/promises"
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path"
import languages from "../ast/rules/languages.json"
import { fileExists } from "./fs"

const FAMILIES = {
    python: {
        languages: [languages.python],
        markers: ["pyrightconfig.json", "pyproject.toml", "setup.cfg", "setup.py", "requirements.txt", "Pipfile"],
    },
    javascript: {
        languages: [languages.typescript, languages.tsx, languages.javascript, languages.jsx],
        markers: ["tsconfig.json", "jsconfig.json", "package.json"],
    },
    java: {
        languages: [languages.java],
        markers: ["pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"],
    },
    c: {
        languages: [languages.c, languages.cpp],
        markers: ["compile_commands.json", "compile_flags.txt", "CMakeLists.txt", "Makefile", "makefile", "meson.build", "BUILD.bazel", "WORKSPACE"],
    },
}

export type Family = keyof typeof FAMILIES

const EXTENSIONS = new Map<string, Family>()
const MARKERS = new Map<string, Family>()
const PROJECT_FILES = new Set<string>()
for (const [family, { languages, markers }] of Object.entries(FAMILIES) as [Family, typeof FAMILIES[Family]][]) {
    for (const { extensions } of languages) {
        for (const extension of extensions) EXTENSIONS.set(extension, family)
    }
    for (const marker of markers) {
        MARKERS.set(marker.toLowerCase(), family)
        PROJECT_FILES.add(marker)
    }
}

const SCAN = { depth: 5, directories: 64, entries: 4096 } as const
const FAMILY_COUNT = Object.keys(FAMILIES).length
const IGNORED = new Set(["node_modules", "target", "build", "dist", "out", "venv", "__pycache__", "coverage", "vendor"])

export interface LspScope {
    readonly directory: string
    readonly workspace: string
}

export function familyFor(path: string): Family | undefined {
    return EXTENSIONS.get(extname(path).toLowerCase())
}

function contains(root: string, path: string): boolean {
    const child = relative(root, path)
    return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child)
}

function canonicalDirectory(path: string): Promise<string> {
    return realpath(path).catch(() => resolve(path))
}

export async function workspaceRoot(directory: string, checkout?: string): Promise<string> {
    const actual = await canonicalDirectory(directory)
    let fallback: string | undefined
    if (checkout) {
        const root = await canonicalDirectory(checkout)
        if (dirname(root) !== root && contains(root, actual)) fallback = root
    }
    let marked: string | undefined
    for (let current = actual; dirname(current) !== current; current = dirname(current)) {
        if (await fileExists(join(current, ".git")) || await fileExists(join(current, ".hg"))) {
            return canonicalDirectory(current)
        }
        if (!fallback && !marked) {
            const markers = await Promise.all([...PROJECT_FILES].map((marker) => fileExists(join(current, marker))))
            if (markers.some(Boolean)) marked = current
        }
    }
    return fallback ?? (marked ? canonicalDirectory(marked) : actual)
}

export async function rootForFile(path: string, scope: LspScope): Promise<string> {
    const directory = dirname(resolve(path))
    if (contains(scope.workspace, directory)) return scope.workspace
    const actual = await canonicalDirectory(directory)
    return contains(scope.workspace, actual) ? scope.workspace : workspaceRoot(actual)
}

export async function detectProject(root: string): Promise<Map<Family, string | undefined>> {
    const detected = new Map<Family, string | undefined>()
    const queue = [{ directory: root, depth: 0 }]
    let remaining = SCAN.entries
    for (const { directory, depth } of queue) {
        const entries = await opendir(directory).catch(() => undefined)
        if (!entries) continue
        for await (const entry of entries) {
            if (--remaining < 0) return detected
            if (entry.name.startsWith(".")) continue
            const name = entry.name.toLowerCase()
            const path = join(directory, entry.name)
            if (entry.isDirectory()) {
                if (depth < SCAN.depth && queue.length < SCAN.directories && !IGNORED.has(name)) {
                    queue.push({ directory: path, depth: depth + 1 })
                }
                continue
            }
            if (!entry.isFile()) continue
            const marker = MARKERS.get(name)
            if (marker && !detected.has(marker)) detected.set(marker, undefined)
            const family = familyFor(name)
            if (family && !detected.get(family)) detected.set(family, path)
            if (detected.size === FAMILY_COUNT && [...detected.values()].every(Boolean)) return detected
        }
    }
    return detected
}
