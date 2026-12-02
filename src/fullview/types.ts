export const FULLVIEW_RPC_ID = "nextcode.fullview"

export const fullviewRpc = {
    id: FULLVIEW_RPC_ID,
    methods: {
        snapshot: {
            input: {
                type: "object",
                properties: {
                    sessionID: { type: "string" },
                },
                required: ["sessionID"],
                additionalProperties: false,
            },
            output: {},
        },
    },
    events: {},
} as const

export interface FullviewSystemPart {
    readonly text: string
    readonly cache?: string
    readonly metadata?: string
}

export interface FullviewTool {
    readonly name: string
    readonly description: string
    readonly input: string
}

export type FullviewPart =
    | {
          readonly type: "text"
          readonly text: string
          readonly cache?: string
          readonly metadata?: string
      }
    | {
          readonly type: "reasoning"
          readonly text: string
          readonly encrypted?: boolean
      }
    | {
          readonly type: "tool-call"
          readonly id: string
          readonly name: string
          readonly namespace?: string
          readonly input: string
          readonly providerExecuted?: boolean
      }
    | {
          readonly type: "tool-result"
          readonly id: string
          readonly name: string
          readonly namespace?: string
          readonly result: string
      }
    | {
          readonly type: "media"
          readonly detail: string
      }
    | {
          readonly type: "compaction"
          readonly provider: string
          readonly id?: string
          readonly text?: string | null
          readonly encrypted?: boolean
      }
    | {
          readonly type: "effort"
          readonly effort?: string
          readonly previous?: string
      }
    | {
          readonly type: "other"
          readonly kind: string
          readonly value: string
      }

export interface FullviewMessage {
    readonly role: string
    readonly parts: readonly FullviewPart[]
    readonly metadata?: string
}

export interface FullviewStats {
    readonly systemParts: number
    readonly systemChars: number
    readonly toolCount: number
    readonly toolChars: number
    readonly messageCount: number
    readonly messageChars: number
    readonly totalChars: number
}

export interface FullviewSnapshot {
    readonly sessionID: string
    readonly capturedAt: number
    readonly agent: string
    readonly model: {
        readonly providerID: string
        readonly modelID: string
        readonly variant?: string
    }
    readonly system: readonly FullviewSystemPart[]
    readonly tools: readonly FullviewTool[]
    readonly messages: readonly FullviewMessage[]
    readonly options: string
    readonly stats: FullviewStats
}

export interface FullviewRequest {
    readonly sessionID: string
}

export interface FullviewResponse {
    readonly snapshot: FullviewSnapshot | null
}
