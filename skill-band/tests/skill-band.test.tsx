import type { On } from 'claude-code';
import type { Engine } from 'claude-code/testing';
import { expect, mock, test } from 'claude-code/testing';

const BAND = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: false,
  maxRows: 10,
  bodyColumns: 100,
  scroll: { offset: 0, bodyRows: 9 },
  view: {},
};
// The surfaces that draw pills, and all of them
const PILL_SURFACES = ['desktop', 'vscode'] as const;
const SURFACES = ['terminal', ...PILL_SURFACES] as const;

const START = { cwd: '/tmp', surface: 'terminal', isInteractive: true } as const;
// A command the person typed
const TYPED = { origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 120 } };

type Skill = {
  source: string;
  pluginName?: string;
  path?: string;
  frontmatter: Record<string, string>;
  // How the engine runs it: inline, or in an agent of its own that the Skill call waits for or not
  runs?: 'foreground' | 'background';
  // A Skill call that answers as soon as its agent is under way, before the agent's first turn is through
  isEager?: true;
  // How its Skill call goes wrong: its agent is stopped, the call reports the skill failed, or it throws past the
  // expansion
  breaks?: 'stopped' | 'fails' | 'throws';
  // Its agent works until the world's hold lets go
  holds?: true;
};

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
  flop: { source: 'built-in', frontmatter: {}, runs: 'foreground', breaks: 'fails' },
  ponder: { source: 'built-in', frontmatter: {}, runs: 'foreground', holds: true },
};

// The session's first id, and how long after a resume the band has looked for the other conversation
const SESSION = 'session-1';
const FOLLOWED_MS = 100;

type World = {
  messages?: unknown[];
  listing?: { name: string; source: string; pluginName?: string }[];
  // The slash commands the typeahead lists, with the line it shows for each
  commands?: { name: string; description: string; source: 'builtin' | 'plugin' | 'user' | 'mcp'; plugin?: string }[];
  // The plugin hears no expansion: an organization's policy plugin sends skill.prompt on past it
  isPassedBy?: boolean;
  isUnreadable?: boolean;
  // What an Agent call with the prompt 'hold' waits for
  hold?: Promise<void>;
  // Why the settings refuse a change
  refuses?: string;
  // What another plugin writes for the setting, whatever was asked
  forces?: boolean;
  // Why every submission is refused on its way
  drops?: string;
  // What the plugin's store holds from earlier sessions
  stored?: Record<string, unknown>;
  // Claude Code shows no /config row for the setting, so the plugin's $.config.set rejects
  isRowMissing?: boolean;
  // The write of the setting fails although the row is there
  isFailing?: boolean;
  // What the organization's managed settings pin the setting to
  pinned?: boolean;
};

// What the engine answers beneath the plugin: the toasts and settings recorded, the clock, and the work left running
// unawaited
function beneath(
  $: Engine,
  on: On,
  {
    messages = [],
    listing = [],
    commands = [],
    isPassedBy = false,
    isUnreadable = false,
    hold,
    refuses,
    forces,
    drops,
    stored,
    isRowMissing = false,
    isFailing = false,
    pinned,
  }: World = {},
) {
  const toasts: string[] = [];
  const settings: { key: string; value: unknown }[] = [];
  const pending: Promise<unknown>[] = [];
  // The id the session runs under, which a /clear or a resume moves on
  const session = { id: SESSION };
  // Whether /config has a row for the setting, which a test may change on the way
  const config = { isRowMissing, isFailing };
  // An expansion as the plugin hears it, or not at all
  const expanded = (name: string) => (isPassedBy ? Promise.resolve() : expand($, name));

  let forks = 0;
  let subagents = 0;

  mock.store(on, stored);
  const clock = mock.clock(on);
  on('skill.prompt', (_$, e) => ({ text: e.text }));
  // The Skill tool expands its skill while it runs; a forking skill then runs in an agent of its own, whose first
  // turn starts right after the expansion
  on('tool.call', { tool: 'Skill' }, async (_$, e) => {
    const skill = SKILLS[e.skill];
    if (skill === undefined) {
      return { result: { success: false, commandName: e.skill } };
    }

    await expanded(e.skill);
    if (skill.breaks === 'throws') {
      throw new Error('broke off');
    }
    if (skill.runs === undefined) {
      return { result: { success: true, commandName: e.skill } };
    }

    forks += 1;
    const agentId = `fork-${forks}`;
    const first = $.turn.start({ text: '', turnId: `${agentId}-t`, agentId });
    if (skill.isEager === true) {
      pending.push(first);
    } else {
      await first;
    }
    if (skill.holds === true) {
      await hold;
    }
    if (skill.breaks === 'stopped') {
      await agentDone($, agentId, true);

      return { result: 'Interrupted', isError: true };
    }
    if (skill.runs === 'background') {
      return {
        result: { success: true, commandName: e.skill, status: 'forked', agentId, result: 'started', background: true },
      };
    }

    await agentDone($, agentId);
    const success = skill.breaks !== 'fails';

    return {
      result: { success, commandName: e.skill, status: 'forked', agentId, result: success ? 'done' : 'failed' },
    };
  });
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
    });
    if (e.prompt === 'background') {
      return { result: 'started' };
    }

    await expanded('commit');
    await expanded('simplify');
    await expanded('review');
    if (e.prompt === 'hold') {
      await hold;
    }
    await agentDone($, agentId);

    return { result: 'done' };
  });
  on('agent.spawn', async (_$, e) => {
    subagents += 1;
    const agentId = `sub-${subagents}`;
    if (!e.background) {
      await $.turn.start({ text: '', turnId: `${agentId}-t`, agentId });
    }

    return { model: 'model', agentId };
  });
  on('prompt.submit', (_$, e) => (drops === undefined ? { text: e.text } : { drop: drops }));
  on('turn.start', (_$, e) => ({ turnId: e.turnId }));
  on('turn.complete', (_$, e) => ({ text: e.answer }));
  on('session.id', () => ({ value: session.id }));
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }));
  on('command.list', () => ({ value: commands }));
  on('ui.invalidate', () => ({ value: undefined }));
  on('ui.toast', (_$, e) => {
    toasts.push(e.text);

    return { value: undefined };
  });
  on('session.messages', () => {
    if (isUnreadable) {
      throw new Error('unreadable');
    }

    return { value: messages as never };
  });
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
  }));
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Box } = $.ui.resolve(e);

    return <Box />;
  });

  on('session.start', (_$, e) => ({ cwd: e.cwd }));
  on('command.register', (_$, e) => ({ value: { command: e.name } }));
  on('config.set', (_$, e) => {
    // A hook that throws is passed by, and with nothing else beneath the call rejects, as Claude Code's does for a
    // key with no row
    if (config.isRowMissing || config.isFailing) {
      throw new Error(`no /config row with key ${e.key}`);
    }
    if (refuses !== undefined) {
      return { deny: refuses };
    }
    const value = forces ?? e.value;
    settings.push({ key: e.key, value });

    return { value };
  });
  // The setting's row in /config, unless Claude Code shows none
  on('config.list', () => ({ value: (config.isRowMissing ? [] : [{ key: 'skill-band.isShown' }]) as never }));
  // The organization's managed settings, with the value they pin the setting to
  on('settings.read', (_$, e) => ({
    value:
      e.source === 'policy' && pinned !== undefined
        ? { pluginConfigs: { 'skill-band@tiger42': { options: { isShown: pinned } } } }
        : {},
  }));
  on('config.describe', (_$, e) => ({
    label: e.label,
    isHidden: e.isHidden,
    ...(e.description === undefined ? {} : { description: e.description }),
  }));

  return { toasts, clock, pending, settings, session, config };
}

// A /clear, or a resume of another conversation: the session ends and the process goes on under another id, which
// the band looks for a moment later
async function ends($: Engine, world: ReturnType<typeof beneath>, reason: 'clear' | 'resume') {
  const ended = world.session.id;
  await $.session.end({ reason, sessionId: ended, resume: { id: ended } });
  world.session.id = `${ended}+`;
  await world.clock.advance(FOLLOWED_MS);
}

async function expand($: Engine, name: string) {
  const skill = SKILLS[name];
  if (skill === undefined) {
    throw new Error(`no skill ${name}`);
  }

  await $.skill.prompt({
    skill: name,
    text: 'body',
    frontmatter: skill.frontmatter,
    source: skill.source,
    ...(skill.pluginName === undefined ? {} : { pluginName: skill.pluginName }),
    ...(skill.path === undefined ? {} : { path: skill.path }),
  });
}

// One turn of the main loop, with what happens in it
async function turn($: Engine, turnId: string, body: () => Promise<unknown> = () => Promise.resolve()) {
  await $.turn.start({ text: '', turnId });
  await body();
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId, reason: 'answer' });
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
  });
}

// A prompt of the person's own, or one that arrives unasked
async function prompt($: Engine, text: string, kind: 'composer' | 'sdk' | 'task-notification' = 'composer') {
  await $.prompt.submit({ text, wait: false, origin: { kind } });
}

// A skill typed as /name: the submission, then its expansion
async function typed($: Engine, name: string) {
  await $.prompt.submit({ text: `/${name}`, command: { name, args: '' }, wait: false, origin: { kind: 'composer' } });
  await expand($, name);
}

function mount($: Engine, surface: (typeof SURFACES)[number]) {
  return $.ui.mount({ plugin: 'skill-band', surface, component: 'AbovePrompt', props: BAND });
}

test('draws no row until a skill is loaded', async ($, on) => {
  beneath($, on);

  for (const surface of SURFACES) {
    const ui = await mount($, surface);

    expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
    await ui.unmount();
  }
});

test("a Skill call of the main loop shows its skill, the plugin's prefix left out", async ($, on) => {
  beneath($, on);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'anthropic-skills:docx' }));

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeDefined();
  expect(await ui.find({ type: 'Button', key: 'skill:anthropic-skills:docx' })).toBeDefined();
  const name = await ui.find({ type: 'Text', text: 'docx' });
  expect(name?.props.color).toBe('autoAccept');
  expect(name?.props.bold).toBe(true);
  await ui.unmount();

  for (const surface of PILL_SURFACES) {
    const pills = await mount($, surface);
    const svgs = await pills.findAll({ type: 'Svg' });

    expect(svgs).toHaveLength(1);
    expect(svgs[0]?.props.alt).toBe(
      'anthropic-skills:docx (skill of the plugin anthropic-skills): Create and edit Word documents.',
    );
    // Four characters of 7.2 px and the padding on either side, unscaled; filled while fresh
    expect(svgs[0]?.props.width).toBe(47);
    expect(String(svgs[0]?.props.source)).toContain('<rect y="3" width="47" height="20" rx="10" fill="#8b5cf6"/>');
    // Room above and below the pill, so wrapped rows stand apart
    expect(svgs[0]?.props.height).toBe(26);
    expect(String(svgs[0]?.props.source)).toContain('fill="#ffffff">docx</text>');
    // The tooltip of an interactive picture
    expect(svgs[0]?.props.isInteractive).toBe(true);
    expect(String(svgs[0]?.props.source)).toContain(
      '<title>anthropic-skills:docx (skill of the plugin anthropic-skills): Create and edit Word documents.</title>',
    );
    await pills.unmount();
  }
});

test("a subagent's skills stay out of the band, its forks too", async ($, on) => {
  beneath($, on);
  await turn($, 't1', async () => {
    await $.tool.call({ tool: 'Skill', skill: 'commit', agentId: 'agent-1' });
    await $.tool.call({ tool: 'Skill', skill: 'review', agentId: 'agent-1' });
    // Skills preloaded into a subagent, expanded with no Skill call and nothing typed, a built-in among them
    await $.tool.call({ tool: 'Agent', description: 'Look', prompt: 'go' });
    await $.tool.call({ tool: 'Agent', description: 'Look again', prompt: 'go' });
  });

  for (const surface of SURFACES) {
    const ui = await mount($, surface);

    expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
    await ui.unmount();
  }
});

test('a typed skill shows, and a second load is counted', async ($, on) => {
  beneath($, on);
  await typed($, 'commit');
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  const ui = await mount($, 'terminal');
  expect((await ui.find({ type: 'Text', text: 'commit' }))?.props.color).toBe('success');
  expect(await ui.find({ type: 'Text', text: ' ×2' })).toBeDefined();
  await ui.unmount();

  const pills = await mount($, 'desktop');
  expect(String((await pills.find({ type: 'Svg' }))?.props.source)).toContain('>commit ×2</text>');
  expect((await pills.find({ type: 'Svg' }))?.props.alt).toBe(
    'commit (project skill, loaded 2 times into the context): Write a commit message.',
  );
  await pills.unmount();
});

test("only the latest turn's skills are emphasized", async ($, on) => {
  beneath($, on);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'anthropic-skills:docx' }));
  await turn($, 't2', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  const ui = await mount($, 'terminal');
  expect((await ui.find({ type: 'Text', text: 'docx' }))?.props.bold).toBe(false);
  expect((await ui.find({ type: 'Text', text: 'commit' }))?.props.bold).toBe(true);
  // In order of the first load, with a separator between
  expect((await ui.findAll({ type: 'Text', text: ' · ' })).length).toBe(1);
  await ui.unmount();

  const pills = await mount($, 'desktop');
  const sources = (await pills.findAll({ type: 'Svg' })).map(svg => String(svg.props.source));
  expect(sources[0]).toContain('fill-opacity="0.16"');
  expect(sources[1]).not.toContain('fill-opacity');
  await pills.unmount();
});

test('two skills alike past their prefix keep their full names', async ($, on) => {
  beneath($, on);
  await turn($, 't1', async () => {
    await $.tool.call({ tool: 'Skill', skill: 'anthropic-skills:docx' });
    await $.tool.call({ tool: 'Skill', skill: 'other:docx' });
  });

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: 'anthropic-skills:docx' })).toBeDefined();
  expect(await ui.find({ type: 'Text', text: 'other:docx' })).toBeDefined();
  await ui.unmount();
});

test('pressing a name on the terminal shows where it comes from and what it does', async ($, on) => {
  const { toasts } = beneath($, on);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  const ui = await mount($, 'terminal');
  await ui.press({ key: 'skill:commit' });
  expect(toasts).toEqual(['commit (project skill): Write a commit message.']);
  await ui.unmount();
});

test('/clear empties the band', async ($, on) => {
  const world = beneath($, on);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));
  await ends($, world, 'clear');

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
  await ui.unmount();
});

test('a resumed conversation names the skills its messages loaded', async ($, on) => {
  const call = (tool_use_id: string, skill: string, result: unknown) => ({
    tool_use_id,
    tool: 'Skill',
    input: { skill },
    result,
    text: 'Launching skill',
  });
  const world = beneath($, on, {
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
  });
  await ends($, world, 'resume');

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: 'docx' })).toBeDefined();
  expect((await ui.find({ type: 'Text', text: 'commit' }))?.props.bold).toBe(false);
  expect(await ui.find({ type: 'Text', text: /×/ })).toBeUndefined();
  expect(await ui.find({ type: 'Text', text: 'explore' })).toBeUndefined();
  expect(await ui.find({ type: 'Text', text: 'color' })).toBeUndefined();
  await ui.unmount();
});

test('a description learned in one session serves a resumed one', async ($, on) => {
  const world = beneath($, on, {
    messages: [{ role: 'user', text: '<command-name>/commit</command-name>', toolUses: [] }],
  });
  // An earlier load stored what the skill is
  await typed($, 'commit');
  await ends($, world, 'clear');
  await ends($, world, 'resume');

  const ui = await mount($, 'desktop');
  expect(String((await ui.find({ type: 'Svg' }))?.props.alt)).toContain(': Write a commit message.');
  await ui.unmount();
});

test('a forking skill in the background shows while it runs, then its outcome until the next prompt', async ($, on) => {
  beneath($, on);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'sweep' }));

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: '⟳ ' })).toBeDefined();
  expect((await ui.find({ type: 'Text', text: 'sweep' }))?.props.italic).toBe(true);
  await ui.unmount();

  for (const surface of PILL_SURFACES) {
    const pills = await mount($, surface);
    const source = String((await pills.find({ type: 'Svg' }))?.props.source);
    // A dashed outline that moves, the mark before the name
    expect(source).toContain('stroke-dasharray="4 3"');
    expect(source).toContain('<animate attributeName="stroke-dashoffset"');
    expect(source).toContain('>⟳</tspan> sweep</text>');
    expect(String((await pills.find({ type: 'Svg' }))?.props.alt)).toContain(
      '(built-in skill, running in an agent of its own)',
    );
    await pills.unmount();
  }

  // Its agent ends; the notification that follows is no prompt of the person's
  await agentDone($, 'fork-1');
  await prompt($, '<task-notification>', 'task-notification');

  const ended = await mount($, 'terminal');
  expect((await ended.find({ type: 'Text', text: '✓ ' }))?.props.color).toBe('success');
  expect((await ended.find({ type: 'Text', text: 'sweep' }))?.props.dimColor).toBe(true);
  await ended.unmount();

  await prompt($, 'Thanks');
  const gone = await mount($, 'terminal');
  expect(await gone.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
  await gone.unmount();
});

test('a forking skill that runs in the foreground has ended once its Skill call answers', async ($, on) => {
  beneath($, on);
  await turn($, 't1', async () => {
    await $.tool.call({ tool: 'Skill', skill: 'commit' });
    // A built-in that no agent follows is loaded inline
    await $.tool.call({ tool: 'Skill', skill: 'simplify' });
    await $.tool.call({ tool: 'Skill', skill: 'review' });
    await $.tool.call({ tool: 'Skill', skill: 'explore' });
  });

  const ui = await mount($, 'terminal');
  expect((await ui.findAll({ type: 'Text', text: '✓ ' })).length).toBe(2);
  expect(await ui.find({ type: 'Text', text: 'simplify' })).toBeDefined();
  // The runs follow the loaded skills, set apart by a bar
  expect((await ui.findAll({ type: 'Text', text: ' | ' })).length).toBe(1);
  expect((await ui.findAll({ type: 'Text', text: ' · ' })).length).toBe(2);
  await ui.unmount();
});

test('a typed forking skill goes with the agent that starts next', async ($, on) => {
  const { toasts } = beneath($, on);
  // Typed, it raises no prompt.submit: the expansion, then its agent. A built-in's frontmatter says nothing
  await expand($, 'review');
  await $.turn.start({ text: '', turnId: 'agent-7-t', agentId: 'agent-7' });

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: '⟳ ' })).toBeDefined();
  await ui.unmount();

  await agentDone($, 'agent-7', true);
  const ended = await mount($, 'terminal');
  expect((await ended.find({ type: 'Text', text: '✗ ' }))?.props.color).toBe('error');
  const [key] = (await ended.findAll({ type: 'Button' })).map(button => String(button.key));
  await ended.press({ key: key ?? '' });
  expect(toasts).toEqual(['review (built-in skill, stopped in its agent)']);
  await ended.unmount();

  // An agent that has run before is no new run's, nor one that starts after a turn of the main loop
  await expand($, 'review');
  await $.turn.start({ text: '', turnId: 'agent-7-t2', agentId: 'agent-7' });
  await agentDone($, 'agent-7');
  await turn($, 't1');
  await $.turn.start({ text: '', turnId: 'agent-8-t', agentId: 'agent-8' });
  // Nor the agent after a skill whose file declares no fork
  await expand($, 'commit');
  await $.turn.start({ text: '', turnId: 'agent-9-t', agentId: 'agent-9' });
  const again = await mount($, 'terminal');
  expect(await again.find({ type: 'Text', text: '⟳ ' })).toBeUndefined();
  expect(await again.findAll({ type: 'Button' })).toHaveLength(1);
  await again.unmount();

  // A skill whose file declares a fork
  await expand($, 'explore');
  await $.turn.start({ text: '', turnId: 'agent-10-t', agentId: 'agent-10' });
  const declared = await mount($, 'terminal');
  expect((await declared.find({ type: 'Text', text: 'explore' }))?.props.italic).toBe(true);
  await declared.unmount();
});

test("a background run's notification tells how it ended", async ($, on) => {
  beneath($, on);
  await turn($, 't1', async () => {
    await $.tool.call({ tool: 'Skill', skill: 'sweep' });
    await $.tool.call({ tool: 'Skill', skill: 'sweep' });
  });

  // The first is stopped with no last turn, the second's turn answered but its notification says it failed
  await prompt(
    $,
    '<task-notification>\n<task-id>fork-1</task-id>\n<status>killed</status>\n</task-notification>',
    'task-notification',
  );
  await agentDone($, 'fork-2');
  await prompt(
    $,
    '<task-notification>\n<task-id>fork-2</task-id>\n<status>failed</status>\n</task-notification>',
    'task-notification',
  );

  const ui = await mount($, 'terminal');
  expect(await ui.findAll({ type: 'Text', text: '✗ ' })).toHaveLength(2);
  expect(await ui.find({ type: 'Text', text: '⟳ ' })).toBeUndefined();
  await ui.unmount();
});

test('a built-in forking skill keeps its outcome when its Skill call fails', async ($, on) => {
  const { toasts } = beneath($, on);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'halt' }));

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: '✗ ' })).toBeDefined();
  const [key] = (await ui.findAll({ type: 'Button' })).map(button => String(button.key));
  await ui.press({ key: key ?? '' });
  expect(toasts).toEqual(['halt (built-in skill, stopped in its agent)']);
  await ui.unmount();
});

test('a background run whose Skill call answers while its agent is being claimed shows once', async ($, on) => {
  const { pending } = beneath($, on);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'dash' }));
  await Promise.all(pending);

  const ui = await mount($, 'terminal');
  expect(await ui.findAll({ type: 'Text', text: 'dash' })).toHaveLength(1);
  expect(await ui.find({ type: 'Text', text: '⟳ ' })).toBeDefined();
  await ui.unmount();
});

test("a subagent's preloads are no runs, and a fork typed while it works still is", async ($, on) => {
  let release = () => {};
  const hold = new Promise<void>(resolve => {
    release = resolve;
  });
  const { clock } = beneath($, on, { hold });

  // In the background, its preloads and then its first turn come after its Agent call has answered; then the
  // engine's own fork starts
  await turn($, 't1', () => $.tool.call({ tool: 'Agent', description: 'Sweep', prompt: 'background' }));
  await expand($, 'simplify');
  await expand($, 'review');
  await $.turn.start({ text: '', turnId: 'sub-1-t', agentId: 'sub-1' });
  await $.turn.start({ text: '', turnId: 'memory-1-t', agentId: 'memory-1' });

  const none = await mount($, 'terminal');
  expect(await none.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
  await none.unmount();

  // A subagent keeps an Agent call of its own open for long; meanwhile the person types a forking skill
  const working = $.tool.call({ tool: 'Agent', description: 'Hold', prompt: 'hold', agentId: 'sub-1' });
  await clock.advance(60_000);
  await expand($, 'review');
  await $.turn.start({ text: '', turnId: 'agent-7-t', agentId: 'agent-7' });

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: '⟳ ' })).toBeDefined();
  expect(await ui.findAll({ type: 'Button' })).toHaveLength(1);
  await ui.unmount();

  release();
  await working;
});

test('a typed expansion whose agent does not follow at once was no fork', async ($, on) => {
  const { clock } = beneath($, on);
  await expand($, 'review');
  await clock.advance(5000);
  await $.turn.start({ text: '', turnId: 'memory-1-t', agentId: 'memory-1' });

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
  await ui.unmount();
});

test('a Skill call that breaks off leaves nothing for a later agent', async ($, on) => {
  beneath($, on);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'crash' }).catch(() => undefined));
  await $.turn.start({ text: '', turnId: 'memory-1-t', agentId: 'memory-1' });

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
  await ui.unmount();
});

test("a personal skill and a plugin's of one short name stay apart", async ($, on) => {
  beneath($, on);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'anthropic-skills:docx' }));
  await typed($, 'docx');

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: 'anthropic-skills:docx' })).toBeDefined();
  // Personal skills in a blue of their own, apart from the managed ones
  expect((await ui.find({ type: 'Text', text: /^docx$/ }))?.props.color).toBe('ide');
  expect(await ui.find({ type: 'Text', text: /×/ })).toBeUndefined();
  await ui.unmount();
});

test("a resumed conversation takes which skill a name is from the session's listing", async ($, on) => {
  const world = beneath($, on, {
    listing: [{ name: 'deploy', source: 'userSettings' }],
    messages: [{ role: 'user', text: '<command-name>/deploy</command-name>', toolUses: [] }],
  });
  // Another project's deploy, learned earlier
  await typed($, 'deploy');
  await ends($, world, 'clear');
  await ends($, world, 'resume');

  const ui = await mount($, 'terminal');
  expect((await ui.find({ type: 'Text', text: 'deploy' }))?.props.color).toBe('ide');
  await ui.unmount();

  const pills = await mount($, 'desktop');
  expect((await pills.find({ type: 'Svg' }))?.props.alt).toBe('deploy (personal skill)');
  await pills.unmount();
});

test('a resume whose messages cannot be read leaves the row empty', async ($, on) => {
  const world = beneath($, on, { isUnreadable: true });
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));
  await ends($, world, 'resume');

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
  await ui.unmount();
});

test('skills expanded at once are all remembered', async ($, on) => {
  const world = beneath($, on, {
    messages: [
      { role: 'user', text: '<command-name>/commit</command-name>', toolUses: [] },
      { role: 'user', text: '<command-name>/deploy</command-name>', toolUses: [] },
    ],
  });
  await Promise.all([expand($, 'commit'), expand($, 'deploy')]);
  await ends($, world, 'resume');

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: 'commit' })).toBeDefined();
  expect(await ui.find({ type: 'Text', text: 'deploy' })).toBeDefined();
  await ui.unmount();
});

test("an ended run goes with a prompt an editor's extension sends", async ($, on) => {
  beneath($, on);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'sweep' }));
  await agentDone($, 'fork-1');

  await prompt($, 'Thanks', 'sdk');
  const ui = await mount($, 'vscode');
  expect(await ui.find({ type: 'Svg' })).toBeUndefined();
  await ui.unmount();
});

test('a row at the top of the band keeps no gap above it', async ($, on) => {
  beneath($, on);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  // The kit stacks the test's row under this one; VS Code's gap under another mod's row is left to a live check
  for (const surface of SURFACES) {
    const ui = await mount($, surface);
    expect((await ui.find({ type: 'Box' }))?.props.marginTop ?? 0).toBe(0);
    await ui.unmount();
  }
});

const HIDDEN = { options: { isShown: false } };

test('with the setting off the row is hidden, and the skills are still counted', HIDDEN, async ($, on) => {
  const { settings } = beneath($, on);
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  for (const surface of SURFACES) {
    const ui = await mount($, surface);
    expect(await ui.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
    await ui.unmount();
  }

  const shown = await $.command.run({ ...TYPED, command: 'skill-band', args: 'on' });
  expect(shown.text).toBe('Skill band shown.');
  expect(settings).toEqual([{ key: 'skill-band.isShown', value: true }]);
  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: 'commit' })).toBeDefined();
  await ui.unmount();
});

test('/skill-band alone switches the row and writes the setting', async ($, on) => {
  const { settings } = beneath($, on);
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  const hidden = await $.command.run({ ...TYPED, command: 'skill-band', args: '' });
  expect(hidden.text).toBe('Skill band hidden in every session; /skill-band on shows it again.');
  const pills = await mount($, 'desktop');
  expect(await pills.find({ type: 'Svg' })).toBeUndefined();
  await pills.unmount();

  await $.command.run({ ...TYPED, command: 'skill-band', args: '' });
  await $.command.run({ ...TYPED, command: 'skill-band', args: ' OFF ' });
  expect(settings.map(setting => setting.value)).toEqual([false, true, false]);

  // Any other word changes nothing
  const unknown = await $.command.run({ ...TYPED, command: 'skill-band', args: 'maybe' });
  expect(unknown.text).toBe('Use /skill-band on, /skill-band off, or /skill-band alone to switch.');
  expect(settings).toHaveLength(3);
});

test('a change the settings refuse leaves the row as it was', async ($, on) => {
  beneath($, on, { refuses: 'managed by the organization' });
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  const refused = await $.command.run({ ...TYPED, command: 'skill-band', args: 'off' });
  expect(refused.text).toBe('Could not change the setting: managed by the organization');
  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: 'commit' })).toBeDefined();
  await ui.unmount();
});

test('the value the settings wrote is what holds', async ($, on) => {
  beneath($, on, { forces: true });
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  const kept = await $.command.run({ ...TYPED, command: 'skill-band', args: 'off' });
  expect(kept.text).toBe('Skill band shown.');
  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: 'commit' })).toBeDefined();
  await ui.unmount();
});

// An organization's managed settings preset the row hidden
const PRESET_HIDDEN = { options: { isShownByDefault: false } };

test("an organization's preset hides the row until the person shows it", PRESET_HIDDEN, async ($, on) => {
  beneath($, on);
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  const hidden = await mount($, 'terminal');
  expect(await hidden.find({ type: 'Text', text: 'commit' })).toBeUndefined();
  await hidden.unmount();

  // The setting already reads on: alone, the command shows the row
  const shown = await $.command.run({ ...TYPED, command: 'skill-band', args: '' });
  expect(shown.text).toBe('Skill band shown.');
  // The next load, in this session or another, keeps it shown
  await $.session.start(START);

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: 'commit' })).toBeDefined();
  await ui.unmount();
});

test('a row the person showed in an earlier session stays shown over the preset', PRESET_HIDDEN, async ($, on) => {
  beneath($, on, { stored: { isChosen: true } });
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: 'commit' })).toBeDefined();
  await ui.unmount();
});

// A switch of the setting in /config: from the menu, typed as /config ...=value, or another plugin's
function switched($: Engine, value: boolean, previous: boolean, kind: 'composer' | 'plugin' = 'composer') {
  return $.config.set({
    key: 'skill-band.isShown',
    value,
    previous,
    provider: { plugin: 'skill-band', tier: 'user' },
    origin: kind === 'plugin' ? { kind, name: 'other' } : { kind },
  });
}

async function isDrawn($: Engine): Promise<boolean> {
  const ui = await mount($, 'terminal');
  const found = await ui.find({ type: 'Text', text: 'commit' });
  await ui.unmount();

  return found !== undefined;
}

// The setting's line in /config, as the menu would draw it
function described($: Engine, key = 'skill-band.isShown') {
  return $.config.describe({
    key,
    label: 'Show the skill band',
    isHidden: false,
    provider: { plugin: 'skill-band', tier: 'user' },
  });
}

test("a switch in /config is the person's choice too, another plugin's is not", PRESET_HIDDEN, async ($, on) => {
  beneath($, on);
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  await switched($, true, true, 'plugin');
  await $.session.start(START);
  expect(await isDrawn($)).toBe(false);

  // The menu shows the setting on: the person switches it off, and on again
  await switched($, false, true);
  expect(await isDrawn($)).toBe(false);
  await switched($, true, false);
  expect(await isDrawn($)).toBe(true);
  // The next load keeps it
  await $.session.start(START);
  expect(await isDrawn($)).toBe(true);
});

test('/config skill-band.isShown=true shows the row a preset hides at once', PRESET_HIDDEN, async ($, on) => {
  beneath($, on);
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  // The value the setting already holds reloads nothing
  await switched($, true, true);
  expect(await isDrawn($)).toBe(true);
});

const OFF_OVER_PRESET = { options: { isShown: false, isShownByDefault: true } };

test("the person's off holds whatever the preset says", OFF_OVER_PRESET, async ($, on) => {
  beneath($, on, { stored: { isChosen: true } });
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  expect(await isDrawn($)).toBe(false);
});

const OFF_UNDER_PRESET = { options: { isShown: false, isShownByDefault: false } };

for (const stored of [undefined, { isChosen: true }]) {
  const chosen = stored === undefined ? 'not chosen' : 'chosen';

  test(`the person's off holds under a preset that hides, ${chosen}`, OFF_UNDER_PRESET, async ($, on) => {
    beneath($, on, stored === undefined ? {} : { stored });
    await $.session.start(START);
    await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

    expect(await isDrawn($)).toBe(false);
  });
}

test('/config leaves the preset out and shows the setting', async ($, on) => {
  beneath($, on);
  await $.session.start(START);

  expect((await described($, 'skill-band.isShownByDefault')).isHidden).toBe(true);
  const setting = await described($);
  expect(setting.isHidden).toBe(false);
});

// Claude Code shows no /config row for the setting
const NO_ROW = { isRowMissing: true };
const KEPT = ' /config has no row for it here, so skill-band keeps the choice itself.';

test('without a /config row the command shows a row the preset hides, and that holds', PRESET_HIDDEN, async ($, on) => {
  beneath($, on, NO_ROW);
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));
  expect(await isDrawn($)).toBe(false);

  const shown = await $.command.run({ ...TYPED, command: 'skill-band', args: 'on' });
  expect(shown.text).toBe(`Skill band shown.${KEPT}`);
  expect(await isDrawn($)).toBe(true);
  await $.session.start(START);
  expect(await isDrawn($)).toBe(true);
});

test('without a /config row the command hides the row, and that holds', async ($, on) => {
  beneath($, on, NO_ROW);
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  const hidden = await $.command.run({ ...TYPED, command: 'skill-band', args: 'off' });
  expect(hidden.text).toBe(`Skill band hidden in every session; /skill-band on shows it again.${KEPT}`);
  expect(await isDrawn($)).toBe(false);
  await $.session.start(START);
  expect(await isDrawn($)).toBe(false);

  // Alone, the command switches from the choice the store keeps
  await $.command.run({ ...TYPED, command: 'skill-band', args: '' });
  expect(await isDrawn($)).toBe(true);
});

test('a switch in /config takes over from a choice kept without a row', async ($, on) => {
  const { config } = beneath($, on, NO_ROW);
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));
  await $.command.run({ ...TYPED, command: 'skill-band', args: 'off' });
  expect(await isDrawn($)).toBe(false);

  // The row is there again, the setting reading on: the person switches it off and on
  config.isRowMissing = false;
  await switched($, false, true);
  await switched($, true, false);
  expect(await isDrawn($)).toBe(true);
  // The kept off is gone: the next load reads the setting
  await $.session.start(START);
  expect(await isDrawn($)).toBe(true);
});

test('a choice kept without a row gives way where /config has the row', async ($, on) => {
  const { config } = beneath($, on, { stored: { isShownChoice: false } });
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));
  // The row is there: the setting decides
  expect(await isDrawn($)).toBe(true);

  // Without the row the kept choice stands in again
  config.isRowMissing = true;
  await $.session.start(START);
  expect(await isDrawn($)).toBe(false);
});

test('the command ends a choice kept without a row once the setting takes it', async ($, on) => {
  const { config, settings } = beneath($, on, { ...NO_ROW, stored: { isShownChoice: false } });
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));
  expect(await isDrawn($)).toBe(false);

  config.isRowMissing = false;
  const shown = await $.command.run({ ...TYPED, command: 'skill-band', args: 'on' });
  expect(shown.text).toBe('Skill band shown.');
  expect(settings).toEqual([{ key: 'skill-band.isShown', value: true }]);
  // No choice is kept any more, also where the row is missing again
  config.isRowMissing = true;
  await $.session.start(START);
  expect(await isDrawn($)).toBe(true);
});

test('a write that fails with the row there is told, and nothing is kept', async ($, on) => {
  beneath($, on, { isFailing: true });
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  const failed = await $.command.run({ ...TYPED, command: 'skill-band', args: 'off' });
  const text = failed.text ?? '';
  expect(text.startsWith('Could not change the setting: ')).toBe(true);
  expect(text.includes('keeps the choice')).toBe(false);
  expect(await isDrawn($)).toBe(true);
  await $.session.start(START);
  expect(await isDrawn($)).toBe(true);
});

const PINNED_OFF = { options: { isShown: false } };

test('a value the organization pins holds over the choice where there is no row', PINNED_OFF, async ($, on) => {
  beneath($, on, { ...NO_ROW, pinned: false, stored: { isShownChoice: true } });
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));
  expect(await isDrawn($)).toBe(false);

  const refused = await $.command.run({ ...TYPED, command: 'skill-band', args: 'on' });
  expect(refused.text).toBe("Could not change the setting: your organization's managed settings set it");
  await $.session.start(START);
  expect(await isDrawn($)).toBe(false);
});

test('a switch in /config that fails without a row leaves the kept choice', async ($, on) => {
  beneath($, on, { ...NO_ROW, stored: { isShownChoice: false } });
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  await switched($, true, false).catch(() => undefined);
  await $.session.start(START);
  expect(await isDrawn($)).toBe(false);
});

test('a change the settings refuse leaves a choice kept without a row in place', async ($, on) => {
  const { config } = beneath($, on, { stored: { isShownChoice: false }, refuses: 'managed by the organization' });
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  await $.command.run({ ...TYPED, command: 'skill-band', args: 'on' });
  await switched($, true, true);
  config.isRowMissing = true;
  await $.session.start(START);
  expect(await isDrawn($)).toBe(false);
});

test('a change the settings refuse leaves the preset to decide', PRESET_HIDDEN, async ($, on) => {
  beneath($, on, { refuses: 'managed by the organization' });
  await $.session.start(START);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  await $.command.run({ ...TYPED, command: 'skill-band', args: 'on' });
  await switched($, true, true);
  await $.session.start(START);
  expect(await isDrawn($)).toBe(false);
});

test('a resumed conversation leaves out the skills that ran in an agent of their own', async ($, on) => {
  const world = beneath($, on, {
    messages: [
      { role: 'user', text: '<command-name>/review</command-name>', toolUses: [] },
      { role: 'user', text: '<command-name>/sweep</command-name>', toolUses: [] },
      { role: 'user', text: '<command-name>/commit</command-name>', toolUses: [] },
    ],
  });
  // Typed, review ran in an agent; called by Claude, so did sweep; commit was loaded
  await expand($, 'review');
  await $.turn.start({ text: '', turnId: 'agent-7-t', agentId: 'agent-7' });
  await agentDone($, 'agent-7');
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'sweep' }));
  await typed($, 'commit');
  await ends($, world, 'clear');
  await ends($, world, 'resume');

  const ui = await mount($, 'terminal');
  expect((await ui.findAll({ type: 'Button' })).map(button => String(button.key))).toEqual(['skill:commit']);
  await ui.unmount();
});

test('a resume counts the skills one response loaded once each, its rows apart or together', async ($, on) => {
  const call = (tool_use_id: string, skill: string) => ({
    tool_use_id,
    tool: 'Skill',
    input: { skill },
    result: { success: true, commandName: skill },
    text: 'Launching skill',
  });
  const world = beneath($, on, {
    messages: [
      { role: 'user', text: 'Write the letter', toolUses: [] },
      // One response, a row for each of its two calls, then their command rows
      { role: 'assistant', text: '', toolUses: [call('u1', 'docx')] },
      { role: 'assistant', text: '', toolUses: [call('u2', 'commit')] },
      { role: 'user', text: '<command-name>docx</command-name>', toolUses: [] },
      { role: 'user', text: '<command-name>commit</command-name>', toolUses: [] },
    ],
  });
  await typed($, 'docx');
  await typed($, 'commit');
  await ends($, world, 'clear');
  await ends($, world, 'resume');

  const ui = await mount($, 'terminal');
  const keys = (await ui.findAll({ type: 'Button' })).map(button => String(button.key));
  expect(keys).toEqual(['skill:docx', 'skill:commit']);
  expect(await ui.find({ type: 'Text', text: / ×/ })).toBeUndefined();
  await ui.unmount();
});

test('a forking skill whose Skill call reports a failure shows it failed', async ($, on) => {
  beneath($, on);
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'flop' }));

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: '✗ ' })).toBeDefined();
  expect(await ui.find({ type: 'Text', text: '✓ ' })).toBeUndefined();
  await ui.unmount();
});

test('a typed skill whose submission was refused leaves no name waiting', async ($, on) => {
  beneath($, on, { drops: 'not now' });
  await $.prompt
    .submit({ text: '/review', command: { name: 'review', args: '' }, wait: false, origin: { kind: 'composer' } })
    .catch(() => undefined);
  // Typed once more, it runs in an agent of its own and raises no prompt.submit
  await expand($, 'review');
  await $.turn.start({ text: '', turnId: 'agent-7-t', agentId: 'agent-7' });

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: '⟳ ' })).toBeDefined();
  expect(await ui.findAll({ type: 'Button' })).toHaveLength(1);
  await ui.unmount();
});

// A command typed over the running turn: it waits for the turn to end
async function queued($: Engine, turnId: string, name: string) {
  const command = { name, args: '' };
  await $.prompt.submit({ text: `/${name}`, command, wait: false, origin: { kind: 'composer' }, turnId });
}

test('a skill typed over a running turn counts once it expands, whatever is typed after it', async ($, on) => {
  beneath($, on);
  await $.turn.start({ text: '', turnId: 't1' });
  await queued($, 't1', 'commit');
  await $.prompt.submit({ text: 'Check the tests too', wait: false, origin: { kind: 'composer' }, turnId: 't1' });
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' });
  await expand($, 'commit');

  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: 'commit' })).toBeDefined();
  await ui.unmount();
});

test("a subagent's preload is not taken for a skill typed over the turn", async ($, on) => {
  const { clock } = beneath($, on);
  await $.turn.start({ text: '', turnId: 't1' });
  await queued($, 't1', 'commit');
  // A subagent the turn starts has commit preloaded, among others
  await $.tool.call({ tool: 'Agent', description: 'Look', prompt: 'go' });

  const none = await mount($, 'terminal');
  expect(await none.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
  await none.unmount();

  await clock.advance(5000);
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' });
  await expand($, 'commit');
  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: 'commit' })).toBeDefined();
  expect(await ui.find({ type: 'Text', text: / ×/ })).toBeUndefined();
  await ui.unmount();
});

test("a skill's file says whether it forks, whatever the cache knew of its name", async ($, on) => {
  const world = beneath($, on, {
    listing: [{ name: 'explore', source: 'projectSettings' }],
    messages: [{ role: 'user', text: '<command-name>/explore</command-name>', toolUses: [] }],
  });
  // This explore runs in an agent of its own
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'explore' }));
  // Another project's explore, whose file declares no fork, loaded by a subagent there
  await $.skill.prompt({
    skill: 'explore',
    text: 'body',
    frontmatter: { description: 'Explore project B.' },
    source: 'projectSettings',
    path: '/b/.claude/skills/explore/SKILL.md',
  });
  await ends($, world, 'clear');
  await ends($, world, 'resume');

  const ui = await mount($, 'terminal');
  expect((await ui.findAll({ type: 'Button' })).map(button => String(button.key))).toEqual(['skill:explore']);
  await ui.unmount();
});

test('a built-in once taken for a fork counts again once typed and loaded inline', async ($, on) => {
  const world = beneath($, on, {
    messages: [{ role: 'user', text: '<command-name>/simplify</command-name>', toolUses: [] }],
  });
  // An unrelated agent starts right after its expansion
  await expand($, 'simplify');
  await $.turn.start({ text: '', turnId: 'memory-1-t', agentId: 'memory-1' });
  await typed($, 'simplify');
  await ends($, world, 'clear');
  await ends($, world, 'resume');

  const ui = await mount($, 'terminal');
  expect((await ui.findAll({ type: 'Button' })).map(button => String(button.key))).toEqual(['skill:simplify']);
  await ui.unmount();
});

test('a session started on a conversation names the skills it loaded, and a reload keeps the band', async ($, on) => {
  beneath($, on, {
    listing: [{ name: 'commit', source: 'projectSettings' }],
    messages: [{ role: 'user', text: '<command-name>/commit</command-name>', toolUses: [] }],
  });
  await $.session.start(START);

  const started = await mount($, 'terminal');
  expect((await started.find({ type: 'Text', text: 'commit' }))?.props.bold).toBe(false);
  await started.unmount();

  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));
  // A reload runs session.start again, on the same conversation
  await $.session.start(START);

  const ui = await mount($, 'terminal');
  expect((await ui.find({ type: 'Text', text: 'commit' }))?.props.bold).toBe(true);
  expect(await ui.find({ type: 'Text', text: ' ×2' })).toBeDefined();
  await ui.unmount();
});

test('a resume shows the other conversation once the session runs under its id', async ($, on) => {
  const world = beneath($, on, {
    listing: [{ name: 'commit', source: 'projectSettings' }],
    messages: [{ role: 'user', text: '<command-name>/commit</command-name>', toolUses: [] }],
  });
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'anthropic-skills:docx' }));
  await $.session.end({ reason: 'resume', sessionId: SESSION, resume: { id: SESSION } });
  await world.clock.advance(5 * FOLLOWED_MS);

  // Still under the ended conversation's id: the band waits
  const waiting = await mount($, 'terminal');
  expect(await waiting.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
  await waiting.unmount();

  world.session.id = 'session-2';
  await world.clock.advance(FOLLOWED_MS);
  const ui = await mount($, 'terminal');
  expect((await ui.findAll({ type: 'Button' })).map(button => String(button.key))).toEqual(['skill:commit']);
  await ui.unmount();
});

test("where expansions pass the band by, a Skill call's skill shows where it comes from", async ($, on) => {
  beneath($, on, {
    isPassedBy: true,
    listing: [{ name: 'anthropic-skills:docx', source: 'plugin', pluginName: 'anthropic-skills' }],
    commands: [
      {
        name: 'anthropic-skills:docx',
        description: 'Create and edit Word  documents.',
        source: 'plugin',
        plugin: 'anthropic-skills',
      },
    ],
  });
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'anthropic-skills:docx' }));

  const ui = await mount($, 'terminal');
  expect((await ui.find({ type: 'Text', text: 'docx' }))?.props.color).toBe('autoAccept');
  expect(await ui.find({ type: 'Text', text: '⟳ ' })).toBeUndefined();
  await ui.unmount();

  const pills = await mount($, 'desktop');
  expect((await pills.find({ type: 'Svg' }))?.props.alt).toBe(
    'anthropic-skills:docx (skill of the plugin anthropic-skills): Create and edit Word documents.',
  );
  await pills.unmount();
});

test('where expansions pass the band by, a skill the session does not list keeps the neutral color', async ($, on) => {
  beneath($, on, { isPassedBy: true });
  await turn($, 't1', () => $.tool.call({ tool: 'Skill', skill: 'commit' }));

  const ui = await mount($, 'terminal');
  expect((await ui.find({ type: 'Text', text: 'commit' }))?.props.color).toBe('text');
  await ui.unmount();
});

// A command typed as /name that the plugin hears no expansion of
async function submitted($: Engine, name: string, turnId?: string) {
  await $.prompt.submit({
    text: `/${name}`,
    command: { name, args: '' },
    wait: false,
    origin: { kind: 'composer' },
    ...(turnId === undefined ? {} : { turnId }),
  });
}

test('where expansions pass the band by, a typed skill shows once its turn has ended', async ($, on) => {
  beneath($, on, { isPassedBy: true, listing: [{ name: 'commit', source: 'projectSettings' }] });
  // A command that is no skill
  await submitted($, 'color');
  await turn($, 't1');

  const none = await mount($, 'terminal');
  expect(await none.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
  await none.unmount();

  await submitted($, 'commit');
  await $.turn.start({ text: '', turnId: 't2' });
  const running = await mount($, 'terminal');
  expect(await running.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
  await running.unmount();

  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' });
  const ui = await mount($, 'terminal');
  const name = await ui.find({ type: 'Text', text: 'commit' });
  expect(name?.props.color).toBe('success');
  expect(name?.props.bold).toBe(true);
  await ui.unmount();
});

test('where expansions pass the band by, a skill typed over a running turn waits for its own', async ($, on) => {
  beneath($, on, { isPassedBy: true, listing: [{ name: 'commit', source: 'projectSettings' }] });
  await $.turn.start({ text: '', turnId: 't1' });
  await submitted($, 'commit', 't1');
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' });

  const none = await mount($, 'terminal');
  expect(await none.find({ type: 'Text', text: /Skills/ })).toBeUndefined();
  await none.unmount();

  await turn($, 't2');
  const ui = await mount($, 'terminal');
  expect(await ui.find({ type: 'Text', text: 'commit' })).toBeDefined();
  await ui.unmount();
});

test('where expansions pass the band by, a forking skill in the foreground shows while it runs', async ($, on) => {
  let release = () => {};
  const hold = new Promise<void>(resolve => {
    release = resolve;
  });
  const { clock } = beneath($, on, { isPassedBy: true, hold, listing: [{ name: 'ponder', source: 'built-in' }] });
  await $.turn.start({ text: '', turnId: 't1' });
  const call = $.tool.call({ tool: 'Skill', skill: 'ponder' });
  await clock.settle();

  const running = await mount($, 'terminal');
  expect(await running.find({ type: 'Text', text: '⟳ ' })).toBeDefined();
  expect((await running.find({ type: 'Text', text: 'ponder' }))?.props.color).toBe('claude');
  await running.unmount();

  release();
  await call;
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' });
  const ended = await mount($, 'terminal');
  expect(await ended.findAll({ type: 'Text', text: '✓ ' })).toHaveLength(1);
  expect(await ended.findAll({ type: 'Button' })).toHaveLength(1);
  await ended.unmount();
});
