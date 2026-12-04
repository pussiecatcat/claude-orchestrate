export type Step = { n: number; text: string }

export type Finished = { status: string; durationSec: number | null; summary: string; model: string | null }

// One dispatch.mjs call in the transcript, keyed by the Bash call's tool_use_id.
export type Card = {
  id: string
  startedMs: number
  nowMs: number
  // The brief as the call named it, resolved where the command allows; null when it cannot be read.
  briefPath: string | null
  // The call's --task and --cd, to pick out its run folder when the brief cannot be read.
  task?: string | null
  cd?: string | null
  title: string
  steps: Step[]
  runDir: string | null
  executor: string | null
  // Executors tried before the current one (quota fallback).
  tried: string[]
  started: number[]
  done: number[]
  calls: number
  activity: string
  lastMs: number | null
  finished: Finished | null
  // Drawn as a transcript row of its own ($.ui.place) on desktop and mobile; older cards hang under their tool row.
  placed?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'dispatch-progress': { cards: Shaped<Record<string, Card>> }
  }
}
