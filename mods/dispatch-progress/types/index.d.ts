export type Step = { n: number; text: string }

export type Finished = { status: string; durationSec: number | null; summary: string; model: string | null }

// One dispatch.mjs call in the transcript, keyed by the Bash call's tool_use_id.
export type Card = {
  id: string
  startedMs: number
  nowMs: number
  briefPath: string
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
