import { sameModel } from './model-routes.js'

// Only a completely unconfigured expert delegates model selection to DSH.
// Read the Host settings service, never an IM copy of its catalog or secrets.
export const automatic = role => role.model === 'inherit' && !role.reasoningEffort

export function allowedModels(ctx) {
  try {
    return (ctx.get('subagentModelSelection')?.allowedRoutes() ?? [])
      .map(({provider, model}) => ({provider, model}))
  } catch {
    // DSH rejects malformed/empty enabled settings. Do not widen that policy.
    return []
  }
}

const permits = (ctx, route) => allowedModels(ctx).some(candidate => sameModel(candidate, route))

export async function expertModelInfo(ctx, route, signal) {
  if (!permits(ctx, route)) throw new Error('该模型未获 DSH 授权。')
  const {provider, model} = route
  const info = await ctx.get('llm').resolveModelInfo(provider, model, signal)
  if (!permits(ctx, route)) throw new Error('DSH 模型授权已变更。')
  return {provider, model, efforts: info.reasoning?.efforts.map(e => e.id) ?? [],
    defaultEffort: info.reasoning?.defaultEffort}
}

// startActivation bypasses the native tool. Mirror its explicit route, Host
// default, then parent precedence, including clearing a same-model effort.
export async function dshSelection(ctx, item, signal) {
  const {provider, model, reasoning_effort: effort} = item
  if (provider || model || effort) {
    const route = {provider, model, reasoningEffort: effort || undefined}
    const permitted = () => permits(ctx, route)
    if (!provider || !model || !permitted()) throw new Error('未授权的专家模型。')
    if (effort && !(await expertModelInfo(ctx, route, signal)).efforts.includes(effort)) {
      throw new Error('模型不支持该思考强度。')
    }
    return {route, permitted}
  }
  const route = ctx.get('subagentModelSelection')?.defaultRoute()
  if (route) return {route: {provider:route.provider, model:route.model, reasoningEffort:undefined}}
}

// A DSH default can be outside the explicit allowlist. It is not a grant
// for a new fallback route. Disabled selection only allows the live parent.
export function permitsBackup(ctx, parent, route) {
  try {
    const routes = ctx.get('subagentModelSelection')?.allowedRoutes()
    if (routes === undefined) return sameModel(parent.model.current(), route)
    return Array.isArray(routes) && routes.some(candidate => sameModel(candidate, route))
  } catch {
    return false
  }
}
