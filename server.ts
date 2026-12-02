import { Plugin } from "@opencode/plugin"
import { registerAstTool } from "./src/ast/tool"
import { registerFullview } from "./src/fullview/server"
import { lspOptions, registerLsp } from "./src/lsp"

export default Plugin.define({
    id: "nextcode",
    async setup(context) {
        const disposeAst = await registerAstTool(context)
        const disposeLsp = await registerLsp(context, lspOptions(context.options))
        const disposeFullview = await registerFullview(context).catch((error) => {
            console.error("nextcode: fullview registration failed", error)
            return undefined
        })
        return async () => {
            await Promise.allSettled([
                disposeAst(),
                disposeLsp(),
                disposeFullview?.() ?? Promise.resolve(),
            ])
        }
    },
})
