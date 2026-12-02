import { trimText } from '../agent/text'
import type { ActionManifest } from '../agent/types'
import { IDENTIFIER } from '../graph/ids'

export type BrowserAction = ActionManifest & { execute: (args: Record<string, unknown>) => unknown }

export function createActionRegistry() {
  const actions = new Map<string, BrowserAction>()
  return {
    register(action: BrowserAction): void {
      if (!action?.name || !action.description || typeof action.execute !== 'function') {
        throw new TypeError('Spotter.action needs a name, a description and an execute function')
      }
      const bad = [action.name, ...Object.keys(action.params ?? {})].find(key => !IDENTIFIER.test(key))
      if (bad !== undefined) throw new TypeError(`Spotter.action: "${bad}" must use only letters, digits and _`)
      const unknown = (action.required ?? []).find(key => !Object.hasOwn(action.params ?? {}, key))
      if (unknown !== undefined) throw new TypeError(`Spotter.action: required "${unknown}" is not in params`)
      actions.set(action.name, action)
    },
    manifest(): ActionManifest[] {
      return [...actions.values()].map(({ execute: _execute, ...manifest }) => manifest)
    },
    async run(name: string, args: Record<string, unknown>): Promise<string> {
      const action = actions.get(name)
      if (!action) return "That action isn't available on this page."
      try {
        const result = await action.execute(args)
        return typeof result === 'string' && trimText(result) ? result : 'Done.'
      } catch (err) {
        return `That didn't work: ${err instanceof Error ? err.message : String(err)}`
      }
    },
  }
}

export type ActionRegistry = ReturnType<typeof createActionRegistry>
