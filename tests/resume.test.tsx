import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code/testing'

const MINUTE = 60_000
const NOON = Date.parse('2026-12-05T12:00:00Z')

const BAND = {
  plugin: 'usage-tracker',
  component: 'AbovePrompt',
  props: { hasSurvey: false, bodyColumns: 120 },
} as const

// A resumed session before its first reply: the engine has no rate-limit
// reading yet, only the context from the transcript.
const resumed = (on: On) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'old-session' }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 1_000_000, tokens: 65_000, percent: 7 }, rateLimits: [] },
  }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '+0000\n', stderr: '' } }))
}

const text = async (ui: { find: (q: { type: 'Text'; text: RegExp }) => Promise<{ text: string } | undefined> }, re: RegExp) =>
  (await ui.find({ type: 'Text', text: re }))?.text

test('a resumed session shows the saved rate limits and its own cache', async ($, on) => {
  mock.clock(on, { now: NOON })
  mock.store(on, {
    windows: [
      { kind: 'five_hour', percentUsed: 17, resetsAt: '2026-12-05T14:20:00Z' },
      { kind: 'seven_day', percentUsed: 9, resetsAt: '2026-12-09T08:00:00Z' },
    ],
    cache: {
      'old-session': { at: NOON - 30 * MINUTE, ttlMs: 60 * MINUTE },
      'other-session': { at: NOON - 5 * MINUTE, ttlMs: 60 * MINUTE },
    },
  })
  resumed(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await text(ui, /^5h$/)).toBe('5h')
  expect(await text(ui, /^17%$/)).toBe('17%')
  expect(await text(ui, /^resets /)).toBe('resets 2:20pm')
  expect(await text(ui, /^9%$/)).toBe('9%')
  expect(await text(ui, /^Context$/)).toBe('Context')
  // Its own stamp, not the other session's.
  expect(await text(ui, /^\d+m$/)).toBe('30m')
  await ui.unmount()
})

test('a saved window that has since reset shows 0% and no reset time', async ($, on) => {
  mock.clock(on, { now: NOON })
  mock.store(on, {
    windows: [
      { kind: 'five_hour', percentUsed: 80, resetsAt: '2026-12-05T11:00:00Z' },
      { kind: 'seven_day', percentUsed: 40, resetsAt: '2026-12-09T08:00:00Z' },
    ],
  })
  resumed(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await text(ui, /^0%$/)).toBe('0%')
  expect(await text(ui, /^resets /)).toBeUndefined()
  expect(await text(ui, /^40%$/)).toBe('40%')
  // No stamp saved for this session: no Cache section.
  expect(await text(ui, /^Cache$/)).toBeUndefined()
  await ui.unmount()
})

test('nothing saved: a resumed session shows only the context', async ($, on) => {
  mock.clock(on, { now: NOON })
  mock.store(on)
  resumed(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await text(ui, /^Context$/)).toBe('Context')
  expect(await text(ui, /^5h$/)).toBeUndefined()
  await ui.unmount()
})

test('a reply saves the rate limits and the cache stamp for the next session', async ($, on) => {
  mock.clock(on, { now: NOON })
  resumed(on)
  // A store in memory the test can look into.
  const saved: Record<string, unknown> = {}
  on('store.get', (_, e) => ({ value: saved[e.key] }))
  on('store.set', (_, e) => {
    saved[e.key] = e.value
    return { value: undefined }
  })
  on('turn.step', async function* (_, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'ok',
      toolUses: [],
      stopReason: 'end_turn',
      usage: {
        input_tokens: 10,
        output_tokens: 10,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 100,
        ephemeral_1h_input_tokens: 100,
        ephemeral_5m_input_tokens: 0,
        model: 'claude-opus-5-5',
      },
    }
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const stream = $.turn.step({ turnId: 't', index: 0, model: 'opus', messageCount: 1 })
  for await (const _ of stream) {
  }
  expect(saved.cache).toEqual({ 'old-session': { at: NOON, ttlMs: 60 * MINUTE } })

  const limits = [{ kind: 'five_hour', percentUsed: 20, resetsAt: '2026-12-05T14:20:00Z', source: 'test' }]
  await $.session.measure({ changed: ['rateLimits'], rateLimits: limits })
  expect(saved.windows).toEqual(limits)
})
