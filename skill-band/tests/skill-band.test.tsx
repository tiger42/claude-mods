import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

const BAND = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: false,
  maxRows: 10,
  bodyColumns: 100,
  scroll: { offset: 0, bodyRows: 9 },
  view: {},
}
// The surfaces that draw pills, and all of them
const PILL_SURFACES = ['desktop', 'vscode'] as const
const SURFACES = ['terminal', ...PILL_SURFACES] as const

type Skill = {
  source: string
  pluginName?: string
  path?: string
  frontmatter: Record<string, string>
  // How the engine runs it: inline, or in an agent of its own that the Skill call waits for or not
  runs?: 'foreground' | 'background'
  // A Skill call that answers as soon as its agent is under way, before the agent's first turn is through
  isEager?: true
  // How its Skill call goes wrong: its agent is stopped, or the call throws past the expansion
  breaks?: 'stopped' | 'throws'
}

// The skills the session can expand, as the engine describes them. A built-in has no file, and its frontmatter
// comes empty
const SKILLS: Record<string, Skill> = {
  'anthropic-skills:docx': {
    source: 'plugin',
    pluginName: 'anthropic-skills',
    path: '/plugins/anthropic-skills/skills/docx/SKILL.md',
    frontmatter: { description: 'Create and edit Word\n  documents.' },
  },
  'other:docx': {
    source: 'plugin',
    pluginName: 'other',
    path: '/plugins/other/skills/docx/SKILL.md',
    frontmatter: { description: 'Another docx.' },
  },
  commit: {
    source: 'projectSettings',
    path: '/repo/.claude/skills/commit/SKILL.md',
    frontmatter: { description: 'Write a commit message.' },
  },
  explore: {
    source: 'userSettings',
    path: '/home/.claude/skills/explore/SKILL.md',
    frontmatter: { description: 'Look around.', context: 'fork' },
    runs: 'foreground',
  },
  // A personal skill of a plugin skill's short name
  docx: {
    source: 'userSettings',
    path: '/home/.claude/skills/docx/SKILL.md',
    frontmatter: { description: 'My own docx.' },
  },
  // Another project's skill of a name this one has too
  deploy: {
    source: 'projectSettings',
    path: '/a/.claude/skills/deploy/SKILL.md',
    frontmatter: { description: 'Deploy project A.' },
  },
  simplify: { source: 'built-in', frontmatter: {} },
  review: { source: 'built-in', frontmatter: {}, runs: 'foreground' },
  sweep: { source: 'built-in', frontmatter: {}, runs: 'background' },
  dash: { source: 'built-in', frontmatter: {}, runs: 'background', isEager: true },
  halt: { source: 'built-in', frontmatter: {}, runs: 'foreground', breaks: 'stopped' },
  crash: { source: 'built-in', frontmatter: {}, breaks: 'throws' },
}

type World = {
  messages?: unknown[]
  listing?: { name: string; source: string; pluginName?: string }[]
  isUnreadable?: boolean
  // What an Agent call with the prompt 'hold' waits for
  hold?: Promise<void>
}

// What the engine answers beneath the plugin: the toasts recorded, the clock, and the work left running unawaited
function beneath($: Engine, on: On, { messages = [], listing = [], isUnreadable = false, hold }: World = {}) {
  const toasts: string[] = []
  const pending: Promise<unknown>[] = []

  let forks = 0
  let subagents = 0

  mock.store(on)
  const clock = mock.clock(on)
  on('skill.prompt', (_$, e) => ({ text: e.text }))
  // The Skill tool expands its skill while it runs; a forking skill then runs in an agent of its own, whose first
  // turn starts right after the expansion
  on('tool.call', { tool: 'Skill' }, async (_$, e) => {
    const skill = SKILLS[e.skill]
    if (skill === undefined) {
      return { result: { success: false, commandName: e.skill } }
    }

    await expand($, e.skill)
    if (skill.breaks === 'throws') {
      throw new Error('broke off')
    }
    if (skill.runs === undefined) {
      return { result: { success: true, commandName: e.skill } }
    }

    forks += 1
    const agentId = `fork-${forks}`
    const first = $.turn.start({ text: '', turnId: `${agentId}-t`, agentId })
    if (skill.isEager === true) {
      pending.push(first)
    } else {
      await first
    }
    if (skill.breaks === 'stopped') {
      await agentDone($, agentId, true)

      return { result: 'Interrupted' as never, isError: true }
    }
    if (skill.runs === 'background') {
      return {
        result: { success: true, commandName: e.skill, status: 'forked', agentId, result: 'started', background: true },
      }
    }

    await agentDone($, agentId)

    return { result: { success: true, commandName: e.skill, status: 'forked', agentId, result: 'done' } }
  })
  // A subagent the Agent tool starts: its first turn comes while the spawn is under way, the skills its definition
  // names are expanded right after. One in the background answers once spawned, its preloads and first turn to come
  on('tool.call', { tool: 'Agent' }, async (_$, e) => {
    const { agentId = '' } = await $.agent.spawn({
      tool_use_id: `toolu-${e.description}`,
      prompt: e.prompt,
      description: e.description,
      subagentType: 'helper',
      provider: { plugin: 'engine', tier: 'core' },
      parentModel: 'model',
      background: e.prompt === 'background',
      fork: false,
    })
    if (e.prompt === 'background') {
      return { result: 'started' as never }
    }

    await expand($, 'commit')
    await expand($, 'simplify')
    await expand($, 'review')
    if (e.prompt === 'hold') {
      await hold
    }
    await agentDone($, agentId)

    return { result: 'done' as never }
  })
  on('agent.spawn', async (_$, e) => {
    subagents += 1
    const agentId = `sub-${subagents}`
    if (!e.background) {
      await $.turn.start({ text: '', turnId: `${agentId}-t`, agentId })
    }

    return { model: 'model', agentId }
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('classic.SessionStart', () => ({}))
  on('ui.toast', (_$, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('session.messages', () => {
    if (isUnreadable) {
      throw new Error('unreadable')
    }

    return { value: messages as never }
  })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      rateLimits: [],
      context: {
        window: 200_000,
        breakdown: {
          skills: {
            totalSkills: listing.length,
            includedSkills: listing.length,
            tokens: 0,
            skillFrontmatter: listing.map(skill => ({ ...skill, tokens: 10 })),
          },
        } as never,
      },
    },
  }))
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Box } = $.ui.resolve(e)

    return <Box />
  })

  return { toasts, clock, pending }
}

async function expand($: Engine, name: string) {
  const skill = SKILLS[name]
  if (skill === undefined) {
    throw new Error(`no skill ${name}`)
  }

  await $.skill.prompt({
    skill: name,
    text: 'body',
    frontmatter: skill.frontmatter,
    source: skill.source,
    ...(skill.pluginName === undefined ? {} : { pluginName: skill.pluginName }),
    ...(skill.path === undefined ? {} : { path: skill.path }),
  })
}

// One turn of the main loop, with what happens in it
async function turn($: Engine, turnId: string, body: () => Promise<unknown> = async () => undefined) {
  await $.turn.start({ text: '', turnId })
  await body()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId, reason: 'answer' })
}

// An agent's turn ends: answered, or stopped
async function agentDone($: Engine, agentId: string, isAborted = false) {
  await $.turn.complete({
    answer: '',
    durationMs: 1,
    isAborted,
    turnId: `${agentId}-t`,
    agentId,
    reason: isAborted ? 'aborted' : 'answer',
  })
}

// A prompt of the person's own, or one that arrives unasked
async function prompt($: Engine, text: string, kind: 'composer' | 'sdk' | 'task-notification' = 'composer') {
  await $.prompt.submit({ text, wait: false, origin: { kind } })
}

// A skill typed as /name: the submission, then its expansion
async function typed($: Engine, name: string) {
  await $.prompt.submit({ text: `/${name}`, command: { name, args: '' }, wait: false, origin: { kind: 'composer' } })
  await expand($, name)
}

function mount($: Engine, surface: (typeof SURFACES)[number]) {
  return $.ui.mount({ plugin: 'skill-band', surface, component: 'AbovePrompt', props: BAND })
}

test('draws no row until a skill is loaded', async ($, on) => {
  beneath($, on)

  for (const surface of SURFACES) {
    const ui = await mount($, surface)

    expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeUndefined()
    await ui.unmount()
  }
})

test("a Skill call of the main loop shows its skill, the plugin's prefix left out", async ($, on) => {
  beneath($, on)
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'anthropic-skills:docx' }))

  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'skill:anthropic-skills:docx' })).toBeDefined()
  const name = await ui.find({ type: 'Text', text: 'docx' })
  expect(name?.props.color).toBe('autoAccept')
  expect(name?.props.bold).toBe(true)
  await ui.unmount()

  for (const surface of PILL_SURFACES) {
    const pills = await mount($, surface)
    const svgs = await pills.findAll({ type: 'Svg' })

    expect(svgs).toHaveLength(1)
    expect(svgs[0]?.props.alt).toBe(
      'anthropic-skills:docx (skill of the plugin anthropic-skills): Create and edit Word documents.',
    )
    // Four characters of 7.2 px and the padding on either side, unscaled; filled while fresh
    expect(svgs[0]?.props.width).toBe(47)
    expect(String(svgs[0]?.props.source)).toContain('<rect y="3" width="47" height="20" rx="10" fill="#8b5cf6"/>')
    // Room above and below the pill, so wrapped rows stand apart
    expect(svgs[0]?.props.height).toBe(26)
    expect(String(svgs[0]?.props.source)).toContain('fill="#ffffff">docx</text>')
    // The tooltip of an interactive picture
    expect(svgs[0]?.props.isInteractive).toBe(true)
    expect(String(svgs[0]?.props.source)).toContain(
      '<title>anthropic-skills:docx (skill of the plugin anthropic-skills): Create and edit Word documents.</title>',
    )
    await pills.unmount()
  }
})

test("a subagent's skills stay out of the band, its forks too", async ($, on) => {
  beneath($, on)
  await turn($, 't1', async () => {
    await $.tool.call({ tool: 'Skill', skill: 'commit', agentId: 'agent-1' })
    await $.tool.call({ tool: 'Skill', skill: 'review', agentId: 'agent-1' })
    // Skills preloaded into a subagent, expanded with no Skill call and nothing typed, a built-in among them
    await $.tool.call({ tool: 'Agent', description: 'Look', prompt: 'go' })
    await $.tool.call({ tool: 'Agent', description: 'Look again', prompt: 'go' })
  })

  for (const surface of SURFACES) {
    const ui = await mount($, surface)

    expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('a typed skill shows, and a second load is counted', async ($, on) => {
  beneath($, on)
  await typed($, 'commit')
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }))

  const ui = await mount($, 'terminal')
  expect((await ui.find({ type: 'Text', text: 'commit' }))?.props.color).toBe('success')
  expect(await ui.find({ type: 'Text', text: ' ×2' })).toBeDefined()
  await ui.unmount()

  const pills = await mount($, 'desktop')
  expect(String((await pills.find({ type: 'Svg' }))?.props.source)).toContain('>commit ×2</text>')
  expect((await pills.find({ type: 'Svg' }))?.props.alt).toBe('commit (project skill, loaded 2 times): Write a commit message.')
  await pills.unmount()
})

test("only the latest turn's skills are emphasized", async ($, on) => {
  beneath($, on)
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'anthropic-skills:docx' }))
  await turn($, 't2', () => $.tool.call({ tool: 'Skill', skill: 'commit' }))

  const ui = await mount($, 'terminal')
  expect((await ui.find({ type: 'Text', text: 'docx' }))?.props.bold).toBe(false)
  expect((await ui.find({ type: 'Text', text: 'commit' }))?.props.bold).toBe(true)
  // In order of the first load, with a separator between
  expect((await ui.findAll({ type: 'Text', text: ' · ' })).length).toBe(1)
  await ui.unmount()

  const pills = await mount($, 'desktop')
  const sources = (await pills.findAll({ type: 'Svg' })).map(svg => String(svg.props.source))
  expect(sources[0]).toContain('fill-opacity="0.16"')
  expect(sources[1]).not.toContain('fill-opacity')
  await pills.unmount()
})

test('two skills alike past their prefix keep their full names', async ($, on) => {
  beneath($, on)
  await turn($, 't1', async () => {
    await $.tool.call({ tool: 'Skill', skill: 'anthropic-skills:docx' })
    await $.tool.call({ tool: 'Skill', skill: 'other:docx' })
  })

  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'anthropic-skills:docx' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'other:docx' })).toBeDefined()
  await ui.unmount()
})

test('pressing a name on the terminal shows where it comes from and what it does', async ($, on) => {
  const { toasts } = beneath($, on)
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }))

  const ui = await mount($, 'terminal')
  await ui.press({ key: 'skill:commit' })
  expect(toasts).toEqual(['commit (project skill): Write a commit message.'])
  await ui.unmount()
})

test('/clear empties the band', async ($, on) => {
  beneath($, on)
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }))
  await $.classic.SessionStart({ source: 'clear' })

  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeUndefined()
  await ui.unmount()
})

test('a resumed conversation names the skills its messages loaded', async ($, on) => {
  const call = (tool_use_id: string, skill: string, result: unknown) => ({
    tool_use_id,
    tool: 'Skill',
    input: { skill },
    result,
    text: 'Launching skill',
  })
  beneath($, on, {
    listing: [
      { name: 'anthropic-skills:docx', source: 'plugin', pluginName: 'anthropic-skills' },
      { name: 'commit', source: 'projectSettings' },
    ],
    messages: [
      { role: 'user', text: 'Write the letter', toolUses: [] },
      {
        role: 'assistant',
        text: '',
        toolUses: [call('u1', 'anthropic-skills:docx', { success: true, commandName: 'anthropic-skills:docx' })],
      },
      // The Skill call's own command row is the same load
      { role: 'user', text: '<command-name>anthropic-skills:docx</command-name>', toolUses: [] },
      {
        role: 'user',
        text: '<command-message>commit</command-message>\n<command-name>/commit</command-name>',
        toolUses: [],
      },
      // A built-in command is no skill
      { role: 'user', text: '<command-name>/color</command-name>', toolUses: [] },
      // Nor is a command's row quoted in a task's report
      {
        role: 'user',
        text: '<task-notification>\nIt quotes <command-name>/commit</command-name>.\n</task-notification>',
        toolUses: [],
      },
      {
        role: 'assistant',
        text: '',
        toolUses: [
          call('u2', 'explore', { success: true, commandName: 'explore', status: 'forked', agentId: 'a', result: '' }),
        ],
      },
    ],
  })
  await $.classic.SessionStart({ source: 'resume' })

  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'docx' })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: 'commit' }))?.props.bold).toBe(false)
  expect(await ui.find({ type: 'Text', text: /×/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'explore' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'color' })).toBeUndefined()
  await ui.unmount()
})

test('a description learned in one session serves a resumed one', async ($, on) => {
  beneath($, on, {
    messages: [{ role: 'user', text: '<command-name>/commit</command-name>', toolUses: [] }],
  })
  // An earlier load stored what the skill is
  await typed($, 'commit')
  await $.classic.SessionStart({ source: 'clear' })
  await $.classic.SessionStart({ source: 'resume' })

  const ui = await mount($, 'desktop')
  expect(String((await ui.find({ type: 'Svg' }))?.props.alt)).toContain(': Write a commit message.')
  await ui.unmount()
})

test('a forking skill in the background shows while it runs, then its outcome until the next prompt', async ($, on) => {
  beneath($, on)
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'sweep' }))

  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: '⟳ ' })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: 'sweep' }))?.props.italic).toBe(true)
  await ui.unmount()

  for (const surface of PILL_SURFACES) {
    const pills = await mount($, surface)
    const source = String((await pills.find({ type: 'Svg' }))?.props.source)
    // A dashed outline that moves, the mark before the name
    expect(source).toContain('stroke-dasharray="4 3"')
    expect(source).toContain('<animate attributeName="stroke-dashoffset"')
    expect(source).toContain('>⟳</tspan> sweep</text>')
    expect(String((await pills.find({ type: 'Svg' }))?.props.alt)).toContain(
      '(built-in skill, running in an agent of its own)',
    )
    await pills.unmount()
  }

  // Its agent ends; the notification that follows is no prompt of the person's
  await agentDone($, 'fork-1')
  await prompt($, '<task-notification>', 'task-notification')

  const ended = await mount($, 'terminal')
  expect((await ended.find({ type: 'Text', text: '✓ ' }))?.props.color).toBe('success')
  expect((await ended.find({ type: 'Text', text: 'sweep' }))?.props.dimColor).toBe(true)
  await ended.unmount()

  await prompt($, 'Thanks')
  const gone = await mount($, 'terminal')
  expect(await gone.find({ type: 'Text', text: /Skills/ })).toBeUndefined()
  await gone.unmount()
})

test('a forking skill that runs in the foreground has ended once its Skill call answers', async ($, on) => {
  beneath($, on)
  await turn($, 't1', async () => {
    await $.tool.call({ tool: 'Skill', skill: 'commit' })
    // A built-in that no agent follows is loaded inline
    await $.tool.call({ tool: 'Skill', skill: 'simplify' })
    await $.tool.call({ tool: 'Skill', skill: 'review' })
    await $.tool.call({ tool: 'Skill', skill: 'explore' })
  })

  const ui = await mount($, 'terminal')
  expect((await ui.findAll({ type: 'Text', text: '✓ ' })).length).toBe(2)
  expect(await ui.find({ type: 'Text', text: 'simplify' })).toBeDefined()
  // The runs follow the loaded skills, set apart by a bar
  expect((await ui.findAll({ type: 'Text', text: ' | ' })).length).toBe(1)
  expect((await ui.findAll({ type: 'Text', text: ' · ' })).length).toBe(2)
  await ui.unmount()
})

test('a typed forking skill goes with the agent that starts next', async ($, on) => {
  const { toasts } = beneath($, on)
  // Typed, it raises no prompt.submit: the expansion, then its agent. A built-in's frontmatter says nothing
  await expand($, 'review')
  await $.turn.start({ text: '', turnId: 'agent-7-t', agentId: 'agent-7' })

  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: '⟳ ' })).toBeDefined()
  await ui.unmount()

  await agentDone($, 'agent-7', true)
  const ended = await mount($, 'terminal')
  expect((await ended.find({ type: 'Text', text: '✗ ' }))?.props.color).toBe('error')
  const [key] = (await ended.findAll({ type: 'Button' })).map(button => String(button.key))
  await ended.press({ key: key ?? '' })
  expect(toasts).toEqual(['review (built-in skill, stopped in its agent)'])
  await ended.unmount()

  // An agent that has run before is no new run's, nor one that starts after a turn of the main loop
  await expand($, 'review')
  await $.turn.start({ text: '', turnId: 'agent-7-t2', agentId: 'agent-7' })
  await agentDone($, 'agent-7')
  await turn($, 't1')
  await $.turn.start({ text: '', turnId: 'agent-8-t', agentId: 'agent-8' })
  // Nor the agent after a skill whose file declares no fork
  await expand($, 'commit')
  await $.turn.start({ text: '', turnId: 'agent-9-t', agentId: 'agent-9' })
  const again = await mount($, 'terminal')
  expect(await again.find({ type: 'Text', text: '⟳ ' })).toBeUndefined()
  expect(await again.findAll({ type: 'Button' })).toHaveLength(1)
  await again.unmount()

  // A skill whose file declares a fork
  await expand($, 'explore')
  await $.turn.start({ text: '', turnId: 'agent-10-t', agentId: 'agent-10' })
  const declared = await mount($, 'terminal')
  expect((await declared.find({ type: 'Text', text: 'explore' }))?.props.italic).toBe(true)
  await declared.unmount()
})

test("a background run's notification tells how it ended", async ($, on) => {
  beneath($, on)
  await turn($, 't1', async () => {
    await $.tool.call({ tool: 'Skill', skill: 'sweep' })
    await $.tool.call({ tool: 'Skill', skill: 'sweep' })
  })

  // The first is stopped with no last turn, the second's turn answered but its notification says it failed
  await prompt(
    $,
    '<task-notification>\n<task-id>fork-1</task-id>\n<status>killed</status>\n</task-notification>',
    'task-notification',
  )
  await agentDone($, 'fork-2')
  await prompt(
    $,
    '<task-notification>\n<task-id>fork-2</task-id>\n<status>failed</status>\n</task-notification>',
    'task-notification',
  )

  const ui = await mount($, 'terminal')
  expect(await ui.findAll({ type: 'Text', text: '✗ ' })).toHaveLength(2)
  expect(await ui.find({ type: 'Text', text: '⟳ ' })).toBeUndefined()
  await ui.unmount()
})

test('a built-in forking skill keeps its outcome when its Skill call fails', async ($, on) => {
  const { toasts } = beneath($, on)
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'halt' }))

  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: '✗ ' })).toBeDefined()
  const [key] = (await ui.findAll({ type: 'Button' })).map(button => String(button.key))
  await ui.press({ key: key ?? '' })
  expect(toasts).toEqual(['halt (built-in skill, stopped in its agent)'])
  await ui.unmount()
})

test('a background run whose Skill call answers while its agent is being claimed shows once', async ($, on) => {
  const { pending } = beneath($, on)
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'dash' }))
  await Promise.all(pending)

  const ui = await mount($, 'terminal')
  expect(await ui.findAll({ type: 'Text', text: 'dash' })).toHaveLength(1)
  expect(await ui.find({ type: 'Text', text: '⟳ ' })).toBeDefined()
  await ui.unmount()
})

test("a subagent's preloads are no runs, and a fork typed while it works still is", async ($, on) => {
  let release = () => {}
  const hold = new Promise<void>(resolve => {
    release = resolve
  })
  const { clock } = beneath($, on, { hold })

  // In the background, its preloads and then its first turn come after its Agent call has answered; then the
  // engine's own fork starts
  await turn($, 't1', () => $.tool.call({ tool: 'Agent', description: 'Sweep', prompt: 'background' }))
  await expand($, 'simplify')
  await expand($, 'review')
  await $.turn.start({ text: '', turnId: 'sub-1-t', agentId: 'sub-1' })
  await $.turn.start({ text: '', turnId: 'memory-1-t', agentId: 'memory-1' })

  const none = await mount($, 'terminal')
  expect(await none.find({ type: 'Text', text: /Skills/ })).toBeUndefined()
  await none.unmount()

  // A subagent keeps an Agent call of its own open for long; meanwhile the person types a forking skill
  const working = $.tool.call({ tool: 'Agent', description: 'Hold', prompt: 'hold', agentId: 'sub-1' })
  await clock.advance(60_000)
  await expand($, 'review')
  await $.turn.start({ text: '', turnId: 'agent-7-t', agentId: 'agent-7' })

  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: '⟳ ' })).toBeDefined()
  expect(await ui.findAll({ type: 'Button' })).toHaveLength(1)
  await ui.unmount()

  release()
  await working
})

test('a typed expansion whose agent does not follow at once was no fork', async ($, on) => {
  const { clock } = beneath($, on)
  await expand($, 'review')
  await clock.advance(5000)
  await $.turn.start({ text: '', turnId: 'memory-1-t', agentId: 'memory-1' })

  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeUndefined()
  await ui.unmount()
})

test('a Skill call that breaks off leaves nothing for a later agent', async ($, on) => {
  beneath($, on)
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'crash' }).catch(() => undefined))
  await $.turn.start({ text: '', turnId: 'memory-1-t', agentId: 'memory-1' })

  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeUndefined()
  await ui.unmount()
})

test("a personal skill and a plugin's of one short name stay apart", async ($, on) => {
  beneath($, on)
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'anthropic-skills:docx' }))
  await typed($, 'docx')

  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'anthropic-skills:docx' })).toBeDefined()
  // Personal skills in a blue of their own, apart from the managed ones
  expect((await ui.find({ type: 'Text', text: /^docx$/ }))?.props.color).toBe('ide')
  expect(await ui.find({ type: 'Text', text: /×/ })).toBeUndefined()
  await ui.unmount()
})

test("a resumed conversation takes which skill a name is from the session's listing", async ($, on) => {
  beneath($, on, {
    listing: [{ name: 'deploy', source: 'userSettings' }],
    messages: [{ role: 'user', text: '<command-name>/deploy</command-name>', toolUses: [] }],
  })
  // Another project's deploy, learned earlier
  await typed($, 'deploy')
  await $.classic.SessionStart({ source: 'clear' })
  await $.classic.SessionStart({ source: 'resume' })

  const ui = await mount($, 'terminal')
  expect((await ui.find({ type: 'Text', text: 'deploy' }))?.props.color).toBe('ide')
  await ui.unmount()

  const pills = await mount($, 'desktop')
  expect((await pills.find({ type: 'Svg' }))?.props.alt).toBe('deploy (personal skill)')
  await pills.unmount()
})

test('a resume whose messages cannot be read leaves the row empty', async ($, on) => {
  beneath($, on, { isUnreadable: true })
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }))
  await $.classic.SessionStart({ source: 'resume' })

  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeUndefined()
  await ui.unmount()
})

test('skills expanded at once are all remembered', async ($, on) => {
  beneath($, on, {
    messages: [
      { role: 'user', text: '<command-name>/commit</command-name>', toolUses: [] },
      { role: 'user', text: '<command-name>/deploy</command-name>', toolUses: [] },
    ],
  })
  await Promise.all([expand($, 'commit'), expand($, 'deploy')])
  await $.classic.SessionStart({ source: 'resume' })

  const ui = await mount($, 'terminal')
  expect(await ui.find({ type: 'Text', text: 'commit' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'deploy' })).toBeDefined()
  await ui.unmount()
})

test("an ended run goes with a prompt an editor's extension sends", async ($, on) => {
  beneath($, on)
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'sweep' }))
  await agentDone($, 'fork-1')

  await prompt($, 'Thanks', 'sdk')
  const ui = await mount($, 'vscode')
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  await ui.unmount()
})

test('a row at the top of the band keeps no gap above it', async ($, on) => {
  beneath($, on)
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }))

  // The kit stacks the test's row under this one; VS Code's gap under another mod's row is left to a live check
  for (const surface of SURFACES) {
    const ui = await mount($, surface)
    expect((await ui.find({ type: 'Box' }))?.props.marginTop ?? 0).toBe(0)
    await ui.unmount()
  }
})
