// A foreground handoff can always release the lane. Only copying a completed
// turn into a new session needs both native Host services.
export function createBranchManager(ctx, runtime) {
  return {
    get available() {
      return typeof ctx.agents.createFromData === 'function'
        && typeof ctx.get('sessionQuery')?.observeSession === 'function'
    },
    fork({ sourceSessionId, cwd }) {
      return runtime.forkSession({ sourceSessionId, workspace: cwd })
    },
  }
}
