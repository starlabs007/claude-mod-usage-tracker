import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code/testing'

const band = (bodyColumns: number) =>
  ({ plugin: 'usage-tracker', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns } }) as const

// A session with both rate limits and a context reading: three sections,
// "5h 17% resets 6:20pm", "Week 9%" and "Context 65k 7%".
const engine = (on: On) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { window: 1_000_000, tokens: 65_000, percent: 7 },
      rateLimits: [
        { kind: 'five_hour', percentUsed: 17, resetsAt: '2026-12-05T18:20:00Z', source: 'test' },
        { kind: 'seven_day', percentUsed: 9, source: 'test' },
      ],
    },
  }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '+0000\n', stderr: '' } }))
}

type Node = { props?: { flexDirection?: string; flexWrap?: string } }
const columns = async (ui: { findAll: (q: { type: 'Box' }) => Promise<unknown[]> }) =>
  ((await ui.findAll({ type: 'Box' })) as Node[]).filter(box => box.props?.flexDirection === 'column').length

for (const surface of ['terminal', 'desktop'] as const) {
  test(`one row when it fits, a 2 × 2 grid when it does not (${surface})`, async ($, on) => {
    mock.clock(on, { now: 0 })
    engine(on)
    await $.session.start({ cwd: '/', surface, isInteractive: true })

    const wide = await $.ui.mount({ ...band(120), surface })
    expect((await wide.find({ type: 'Text', text: /^Context$/ }))?.text).toBe('Context')
    expect(await columns(wide)).toBe(0)
    await wide.unmount()

    const narrow = await $.ui.mount({ ...band(50), surface })
    expect((await narrow.find({ type: 'Text', text: /^Context$/ }))?.text).toBe('Context')
    expect(await columns(narrow)).toBe(2)
    // The window grows: the same band goes back to one row.
    await narrow.redraw(band(120).props)
    expect(await columns(narrow)).toBe(0)
    await narrow.unmount()

    // Band not measured: the surface's width decides.
    const small = await $.ui.mount({ ...band(0), surface, viewport: { columns: 50, rows: 40 } })
    expect(await columns(small)).toBe(2)
    await small.unmount()

    // No width at all: one row that wraps rather than clips.
    const unknown = await $.ui.mount({ ...band(0), surface })
    expect(await columns(unknown)).toBe(0)
    const boxes = (await unknown.findAll({ type: 'Box' })) as Node[]
    expect(boxes.some(box => box.props?.flexWrap === 'wrap')).toBe(true)
    await unknown.unmount()
  })
}
