import { atom, read, update } from 'claude-code';
import type {
  CommandRunResult,
  EngineInterface,
  PromptSubmitInput,
  Register,
  RenderElement,
  SkillPromptInput,
  TurnCompleteInput,
} from 'claude-code';

import type { SkillEntry, SkillInfo, SkillRun } from '../types';

// The skills loaded into the main conversation
const skills = atom({ plugin: 'skill-band', key: 'skills' } as const, []);
// Counts the main loop's turns, so the band can tell which skills the latest one loaded
const turn = atom({ plugin: 'skill-band', key: 'turn' } as const, 0);
// The forking skills the main conversation started, each in an agent of its own
const runs = atom({ plugin: 'skill-band', key: 'runs' } as const, []);
// Whether the row is drawn: the plugin's setting, which /skill-band switches
const isShown = atom({ plugin: 'skill-band', key: 'isShown' } as const, true);
// Whether a turn of the main loop runs, kept where a reload of the module leaves it
const working = atom({ plugin: 'skill-band', key: 'isWorking' } as const, false);
// The session id whose conversation the band shows, so a reload keeps the band and another conversation rebuilds it
const conversation = atom({ plugin: 'skill-band', key: 'conversation' } as const, '');

// What every session learns about a skill, kept across sessions: a resumed conversation names its skills only
const STORE_KEY = 'info';
const STORE_MAX = 300;
// Whether the person has switched the row themselves, kept across sessions: until then an organization's preset
// decides whether it shows
const CHOSEN_KEY = 'isChosen';
// The person's choice where /config has no row for the setting, as in some sessions of a mod an organization's
// managed settings enable: the store keeps it in the setting's place, across sessions
const CHOICE_KEY = 'isShownChoice';

// A forking skill typed as /name has its agent start within milliseconds: an expansion this old was none
const CLAIM_MS = 2000;
// The skills preloaded into a subagent are expanded right after its first turn has started
const PRELOAD_MS = 2000;
// After a resume the session takes the other conversation's id a moment later: looked for this often, this long
const FOLLOW_MS = 100;
const FOLLOW_TRIES = 50;

// Text colors on the terminal: the theme's keys, so they suit a light and a dark theme alike, each a hue of its own
const THEME: Record<string, string> = {
  userSettings: 'ide',
  projectSettings: 'success',
  policySettings: 'permission',
  plugin: 'autoAccept',
  'built-in': 'claude',
  mcp: 'warning',
  syncedSkills: 'planMode',
};
const THEME_OTHER = 'text';

// Pill colors on the other surfaces: middle tones that read on a light and a dark background
const HEX: Record<string, string> = {
  userSettings: '#3b82f6',
  projectSettings: '#16a34a',
  policySettings: '#6366f1',
  plugin: '#8b5cf6',
  'built-in': '#d97757',
  mcp: '#d97706',
  syncedSkills: '#0d9488',
};
const HEX_OTHER = '#64748b';

const ORIGINS: Record<string, string> = {
  userSettings: 'personal skill',
  projectSettings: 'project skill',
  policySettings: 'managed skill',
  'built-in': 'built-in skill',
  mcp: 'MCP skill',
  syncedSkills: 'skill from the claude.ai account',
};

// The mark before a run: its own color while it runs, the outcome's once it has ended
const MARKS: Record<SkillRun['state'], { glyph: string; theme?: string; hex?: string; words: string }> = {
  running: { glyph: '⟳', words: 'running in an agent of its own' },
  done: { glyph: '✓', theme: 'success', hex: '#16a34a', words: 'finished in its agent' },
  failed: { glyph: '✗', theme: 'error', hex: '#dc2626', words: 'failed in its agent' },
  stopped: { glyph: '✗', theme: 'error', hex: '#dc2626', words: 'stopped in its agent' },
};

// How a background task's notification says its run ended
const REPORTED: Record<string, Exclude<SkillRun['state'], 'running'>> = {
  completed: 'done',
  failed: 'failed',
  stopped: 'stopped',
  killed: 'stopped',
};

// A pill is drawn in a monospace font, so its width follows from the number of characters
const PILL_H = 20;
// Room above and below each pill inside its picture, so wrapped rows of pills stand apart on every surface
const PILL_MARGIN = 3;
const PILL_BOX_H = PILL_H + 2 * PILL_MARGIN;
// The room VS Code keeps above the row under another mod's row: about half a line
const GAP_PX = 9;
const GAP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="${GAP_PX}"/>`;
const PILL_FONT = 12;
const PILL_CHAR_W = PILL_FONT * 0.6;
const PILL_PAD = 9;
const PILL_FONTS = `ui-monospace, SFMono-Regular, Menlo, Consolas, 'DejaVu Sans Mono', monospace`;
// An interactive picture's own styles: the arrow and no text selection over the name, a brighter pill under the pointer
const PILL_STYLE =
  '<style>*{cursor:default;-webkit-user-select:none;user-select:none}svg:hover{filter:brightness(1.15)}</style>';

// How a skill is drawn: loaded (in the latest turn or before), or a run in an agent and how it stands
type Look = 'fresh' | 'loaded' | SkillRun['state'];

// One name in the band, loaded or run
type Item = SkillInfo & { key: string; isRun: boolean; label: string; count: number; look: Look; details: string };

// A Skill call of the main loop in flight: the skill its expansion reported, what the session's listing told of it
// where no expansion is heard, and the run started for it
type Call = { name: string; info: SkillInfo | null; guess?: SkillInfo; run: string | null };

// A command typed as /name, with the count of the main loop's turns when it was typed
type Typed = { name: string; turn: number };

// What a look at the session's conversation found: the band's own, another one taken up, or one with nothing written
// yet
type Adopted = 'same' | 'taken' | 'empty';

// An expansion that may be a forking skill's, until the next agent shows whether it was: a Skill call's, or a
// loose one (typed) with the time it came
type Candidate = { info: SkillInfo; call: Call } | { info: SkillInfo; call?: undefined; at: number };

// What the cache keeps of a skill: what it is, and whether it ran in an agent of its own
type Cached = SkillInfo & { isFork?: true };

export const register: Register = (on, options) => {
  const calls = new Set<Call>();
  // The skills a subagent's Skill calls are expanding
  const subagentCalls: string[] = [];
  const candidates: Candidate[] = [];
  // The agents whose first turn has come
  const agents = new Set<string>();
  // The Agent tool's spawns in flight, the main loop's or a subagent's: an agent whose first turn comes meanwhile is
  // theirs. And when the latest spawn answered: the skills preloaded into its agent are expanded right after
  let spawning = 0;
  let spawnedAt = Number.NEGATIVE_INFINITY;
  // The commands typed as /name, waiting for their expansion in the order they came: one typed over a running turn
  // expands once that turn has ended
  const typed: Typed[] = [];
  // Whether this plugin hears skill.prompt. An organization's policy plugin (sec-default, on Team and Enterprise
  // plans) sends it on past the plugins a person installs, and then the band learns of a skill by other ways
  let hearsExpansions = false;
  // The writes of the skill cache, one after another
  let saving: Promise<unknown> = Promise.resolve();
  // Per surface, whether another mod's row stands above this one in the band
  const isBelow = new Map<string, boolean>();

  // Loose candidates no agent followed were no forking skill's
  const dropLoose = () => {
    for (let i = candidates.length - 1; i >= 0; i--) {
      if (candidates[i]?.call === undefined) {
        candidates.splice(i, 1);
      }
    }
  };

  // A Skill call that has answered, or broken off, is no candidate any more
  const release = (call: Call) => {
    calls.delete(call);
    const index = candidates.findIndex(c => c.call === call);
    if (index >= 0) {
      candidates.splice(index, 1);
    }
  };

  on('prompt.submit', async ($, e, next) => {
    // Only a skill's command expands, once it runs: at once in an idle session, else after the running turn. A
    // prompt the person submits while idle comes after every earlier one has run, so a name still waiting was no
    // skill's. What arrives unasked (a task's notification) leaves the names waiting
    const isPersons = isPersonsPrompt(e);
    if (isPersons && e.turnId === undefined) {
      typed.length = 0;
    }
    const mine = e.command === undefined ? undefined : { name: e.command.name, turn: await read($, turn) };
    if (mine !== undefined) {
      typed.push(mine);
    }

    if (isPersons) {
      // The person has seen how the runs ended
      await clearEnded($).catch(() => undefined);
    } else if (e.origin.kind === 'task-notification') {
      for (const [agentId, state] of notified(e.text)) {
        await end($, agentId, state, true).catch(() => undefined);
      }
    }

    const result = await next(e);
    // A submission refused on its way expands nothing: its name waits no longer
    const index = mine === undefined ? -1 : typed.indexOf(mine);
    if (result.drop !== undefined && index >= 0) {
      typed.splice(index, 1);
    }

    return result;
  });

  on('turn.start', async ($, e, next) => {
    try {
      if (e.agentId === undefined) {
        dropLoose();
        // A conversation the session took up unseen (a resume picked at the start) shows from its first turn on
        await adopt($).catch(() => undefined);
        await update($, working, () => true).catch(() => undefined);
        await update($, turn, n => n + 1);
      } else if (!agents.has(e.agentId)) {
        agents.add(e.agentId);
        if (spawning > 0) {
          dropLoose();
        } else {
          // A forking skill's agent starts its first turn right after the skill's expansion. The Skill call's run is
          // claimed at once, before its answer can come
          const found = candidates.pop();
          dropLoose();
          const id = newRunId();
          if (found?.call !== undefined) {
            found.call.run = id;
          }
          if (found !== undefined && (found.call !== undefined || (await $.clock.now()) - found.at <= CLAIM_MS)) {
            await start($, found.info, e.agentId, 'running', id);
            if (found.call === undefined) {
              saving = saving.then(() => remember($, found.info, true)).catch(() => undefined);
            }
          }
        }
      }
    } catch {
      // The band misses this turn
    }

    return next(e);
  });

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      // Before the turn is over, so a typed skill counts as the latest turn's
      if (!hearsExpansions) {
        const loaded = await loadTyped($, typed).catch(() => []);
        for (const info of loaded) {
          saving = saving.then(() => remember($, info, false)).catch(() => undefined);
        }
      }
      await update($, working, () => false).catch(() => undefined);
    } else {
      await end($, e.agentId, outcome(e), false).catch(() => undefined);
    }

    return next(e);
  });

  // A spawn by the Agent tool; a fork no tool call starts carries no tool_use_id
  on('agent.spawn', async ($, e, next) => {
    if (e.tool_use_id === '') {
      return next(e);
    }

    spawning += 1;
    try {
      const spawned = await next(e);
      // Its agent's first turn may have come while the spawn was under way, or comes after
      if (spawned.agentId !== undefined) {
        agents.add(spawned.agentId);
      }
      spawnedAt = await $.clock.now().catch(() => spawnedAt);

      return spawned;
    } finally {
      spawning -= 1;
    }
  });

  // Every expansion: the main loop's Skill calls, a typed /name, and the skills a subagent is given or loads
  on('skill.prompt', async ($, e, next) => {
    hearsExpansions = true;
    const result = await next(e);
    const info = describe(e);

    // A skill's file says whether it forks. A built-in has no file and comes with empty frontmatter: whether an
    // agent of its own starts tells
    const declared = e.frontmatter.context;
    const mayFork = declared === 'fork' || (declared === undefined && e.path === undefined);
    // What this expansion tells of whether the skill forks; nothing for a built-in, until its run or a typed load
    let isFork = declared === 'fork' ? true : mayFork ? undefined : false;
    let isLoaded = false;

    try {
      const now = await $.clock.now();
      // From here until the expansion is placed nothing waits, so two at once each find their own call or name
      const call = [...calls].find(c => c.info === null && isSame(c.name, e.skill));
      const index = typed.findIndex(t => isSame(t.name, e.skill));
      if (call !== undefined) {
        call.info = info;
        // The guess the call made before any expansion was heard gives way to what this one tells
        const own = candidates.findIndex(c => c.call === call);
        if (own >= 0 && mayFork) {
          candidates[own] = { info, call };
        } else if (own >= 0) {
          candidates.splice(own, 1);
        } else if (mayFork) {
          candidates.push({ info, call });
        }
      } else if (subagentCalls.some(name => isSame(name, e.skill))) {
        // A subagent's: its text never reaches the main conversation
      } else if (spawning > 0 || now - spawnedAt <= PRELOAD_MS) {
        // While a subagent is spawned, or right after, it is that subagent's preload, even of a name typed and
        // waiting
      } else if (declared !== 'fork' && index >= 0) {
        // A forking skill's command raises no prompt.submit: a typed one that expands is loaded inline
        typed.splice(index, 1);
        isFork = false;
        isLoaded = true;
      } else if (mayFork) {
        // A forking skill typed as /name: its agent tells
        candidates.push({ info, at: now });
      }
    } catch {
      // The band misses this skill
    }

    saving = saving.then(() => remember($, info, isFork)).catch(() => undefined);
    await saving;
    if (isLoaded) {
      await add($, info).catch(() => undefined);
    }

    return result;
  });

  on('tool.call', { tool: 'Skill' }, async ($, e, next) => {
    // A subagent's Skill calls stay out of the band, its forks too
    if (e.agentId !== undefined) {
      subagentCalls.push(e.skill);
      try {
        return await next(e);
      } finally {
        subagentCalls.splice(subagentCalls.indexOf(e.skill), 1);
      }
    }

    const call: Call = { name: e.skill, info: null, run: null };
    calls.add(call);
    if (!hearsExpansions) {
      // No expansion may come to tell which skill this is and whether it forks: the session's listing tells the one,
      // and a skill this machine has not seen loaded inline is taken for a fork until the call answers
      try {
        const guess = await lookup($, e.skill);
        const cached = (await cache($))[guess.name];
        call.guess = guess;
        if (cached === undefined || cached.isFork === true) {
          candidates.push({ info: guess, call });
        }
      } catch {
        // The call's answer tells the band
      }
    }
    const ran = await next(e).catch(async (error: unknown) => {
      release(call);
      // A call that broke off takes its run with it
      if (call.run !== null) {
        await fail($, call.run).catch(() => undefined);
      }
      throw error;
    });
    release(call);

    // The band's bookkeeping never costs the call its result
    try {
      const isOk = ran.deny === undefined && ran.isError !== true;
      if (isOk && ran.result.status === 'forked') {
        // The result names the run's agent: in the background it has just started, else it has ended
        const { agentId } = ran.result;
        const isBackground = ran.result.background === true;
        const isFailed = ran.result.success === false;
        agents.add(agentId);
        const info = call.info ?? call.guess ?? (await lookup($, ran.result.commandName || e.skill));
        if (info.source !== 'unknown') {
          saving = saving.then(() => remember($, info, true)).catch(() => undefined);
        }
        if (call.run !== null) {
          await settle($, call.run, agentId, isBackground, isFailed);
        } else {
          const state = isFailed ? 'failed' : isBackground ? 'running' : 'done';
          await start($, info, agentId, state, newRunId());
        }
      } else if (isOk && ran.result.success) {
        // Loaded inline: an agent that started meanwhile was another's
        if (call.run !== null) {
          await discard($, call.run);
        }
        const info = call.info ?? call.guess ?? (await lookup($, ran.result.commandName || e.skill));
        if (info.source !== 'unknown') {
          saving = saving.then(() => remember($, info, false)).catch(() => undefined);
        }
        await add($, info);
      } else if (call.run !== null) {
        await fail($, call.run);
      }
    } catch {
      // The band misses this call
    }

    return ran;
  });

  // A /clear or a resume ends the conversation the band shows; the process goes on under another session id. The
  // engine's own event, which an organization's policy plugin leaves to every plugin, unlike classic.SessionStart
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      try {
        typed.length = 0;
        candidates.length = 0;
        await update($, conversation, () => e.sessionId);
        await update($, runs, () => []);
        await update($, skills, () => []);
        if (e.reason === 'resume') {
          follow($);
        }
      } catch {
        // A band left as it was is no reason to hold up the session
      }
    }

    return next(e);
  });

  on('session.start', async ($, e, next) => {
    // A change of the setting reloads the module, and each load starts here. Where /config has no row for the
    // setting, a choice the store keeps stands in for it. The setting reads on until it is switched, so only an off
    // is surely the person's; their on holds once they have switched the row themselves. Until then an organization's
    // preset decides, and the row shows where there is none
    const isChosen = (await $.store.get(CHOSEN_KEY).catch(() => undefined)) === true;
    const kept = await $.store.get(CHOICE_KEY).catch(() => undefined);
    const standing = typeof kept === 'boolean' && (await standsIn($)) ? kept : undefined;
    await update(
      $,
      isShown,
      () => standing ?? (options.isShown !== false && (isChosen || options.isShownByDefault !== false)),
    );
    // Without the command the setting is still in /config. It waits for a turn to end: the setting's change reloads
    // the module
    await $.command
      .register({
        name: 'skill-band',
        description: 'Show or hide the skill band (on, off, or nothing to switch)',
        argumentHint: 'on|off',
      })
      .catch(() => undefined);
    // A session started on a conversation that has messages (--resume, --continue) shows the skills it loaded. A
    // reload keeps the band, its conversation being the same
    await adopt($).catch(() => undefined);

    return next(e);
  });

  on('command.run', { command: 'skill-band' }, ($, e) => setShown($, e.args));

  // A switch in /config is the person's choice as much as the command: from the menu, or sent over Remote Control, as
  // the band takes the person's prompts from there too. The setting then holds it again, in place of a choice the
  // store kept. Both count before the setting is written, since the write may reload the module in this session or
  // another one; a change that does not come through puts them back. A value the setting already holds reloads
  // nothing, so the row follows it here
  on('config.set', { key: 'skill-band.isShown' }, async ($, e, next) => {
    if (e.origin?.kind !== 'composer' && e.origin?.kind !== 'bridge') {
      return next(e);
    }

    const wasChosen = (await $.store.get(CHOSEN_KEY).catch(() => undefined)) === true;
    await $.store.set(CHOSEN_KEY, true).catch(() => undefined);
    const kept = await keep($, undefined);
    const result = await next(e).catch(async (error: unknown) => {
      await restore($, wasChosen, kept);
      throw error;
    });
    if (result.deny === undefined) {
      await update($, isShown, () => result.value !== false).catch(() => undefined);
    } else {
      await restore($, wasChosen, kept);
    }

    return result;
  });

  // The preset is for an organization's managed settings, not a choice of the person's: /config leaves it out
  on('config.describe', { key: 'skill-band.isShownByDefault' }, async ($, e, next) => ({
    ...(await next(e)),
    isHidden: true,
  }));

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const loaded = await read($, skills);
    const started = await read($, runs);
    if (e.props.hasSurvey || !(await read($, isShown)) || (loaded.length === 0 && started.length === 0)) {
      return next(e);
    }

    const below = await next(e);
    const items = itemize(loaded, started, await read($, turn));
    const { Box, Button, Text } = $.ui.resolve(e);
    let row: RenderElement;

    if (e.surface === 'desktop' || e.surface === 'vscode') {
      const { Svg } = $.ui.resolve(e);
      // Each pill an interactive picture, whose own tooltip tells in the Desktop app what the skill is. VS Code draws
      // every picture as an image, without one
      row = (
        <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={1}>
          <Text dimColor>Skills</Text>
          {items.map(item => {
            const { source, width } = pill(item);

            return <Svg source={source} alt={summary(item)} width={width} height={PILL_BOX_H} isInteractive />;
          })}
        </Box>
      );
    } else {
      // The terminal and the mobile apps: the names as text, each a control that shows its description; the runs
      // follow the loaded skills, set apart by a bar
      row = (
        <Box flexDirection="row" flexWrap="wrap">
          <Text dimColor>{'◆ Skills  '}</Text>
          {items.map((item, i) => {
            const before = items[i - 1];
            const color = THEME[item.source] ?? THEME_OTHER;
            const mark = item.isRun ? MARKS[item.look as SkillRun['state']] : undefined;

            return (
              <Box flexDirection="row">
                {before !== undefined && <Text dimColor>{before.isRun === item.isRun ? ' · ' : ' | '}</Text>}
                <Button key={item.key} plain onPress={() => $.ui.toast(summary(item))}>
                  {mark !== undefined && <Text color={mark.theme ?? color}>{`${mark.glyph} `}</Text>}
                  <Text
                    color={color}
                    bold={item.look === 'fresh'}
                    italic={item.look === 'running'}
                    dimColor={item.isRun && item.look !== 'running'}
                  >
                    {item.label}
                  </Text>
                  {item.count > 1 && <Text dimColor>{` ×${item.count}`}</Text>}
                </Button>
              </Box>
            );
          })}
        </Box>
      );
    }

    const band = (
      <Box flexDirection="row" flexWrap="wrap" justifyContent="space-between" columnGap={1}>
        {row}
        {below}
      </Box>
    );
    if (e.surface !== 'vscode' || isBelow.get(e.surface) !== true) {
      return band;
    }

    // VS Code stacks the band's rows with no room between them, and spaces a Box only by whole lines: an empty
    // picture keeps half a line from the row above
    const { Svg } = $.ui.resolve(e);
    return (
      <Box flexDirection="column">
        <Svg source={GAP_SVG} alt="" width={1} height={GAP_PX} />
        {band}
      </Box>
    );
  });

  // Whether another mod's row stands above this one shows only once the band's rows have settled: a change draws the
  // row again
  on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) => {
    if (e.surface === 'vscode') {
      const isNow = e.props.rows.findIndex(row => row.plugin === 'skill-band') > 0;
      if (isBelow.get(e.surface) !== isNow) {
        isBelow.set(e.surface, isNow);
        $.ui.invalidate('ui.render');
      }
    }

    return next(e);
  });
};

// /skill-band on or off, or alone to switch. The choice lives in the plugin's settings, where /config shows it too,
// and holds in every session. Where /config has no row for the setting, the store keeps the choice in its place
async function setShown($: EngineInterface, args: string): Promise<CommandRunResult> {
  const word = args.trim().toLowerCase();
  if (word !== '' && word !== 'on' && word !== 'off') {
    return { text: 'Use /skill-band on, /skill-band off, or /skill-band alone to switch.', isTextDisplayOnly: true };
  }

  const asked = word === '' ? !(await read($, isShown)) : word === 'on';
  // From now on the person's choice holds over an organization's preset, and the setting holds it in place of a
  // choice the store kept. Both count before the setting is written, since the write may reload the module in this
  // session or another one; a change that does not come through puts them back
  const wasChosen = (await $.store.get(CHOSEN_KEY).catch(() => undefined)) === true;
  await $.store.set(CHOSEN_KEY, true).catch(() => undefined);
  const kept = await keep($, undefined);
  let value: boolean;
  let isKept = false;
  try {
    // Another plugin's hook may write another value than the one asked for
    const set = await $.config.set({ key: 'skill-band.isShown', value: asked });
    if (set.deny !== undefined) {
      await restore($, wasChosen, kept);

      return { text: `Could not change the setting: ${set.deny}`, isTextDisplayOnly: true };
    }
    value = set.value !== false;
  } catch (error: unknown) {
    // The call rejects where /config has no row for the setting, and the store then keeps the choice in its place.
    // A value the organization's managed settings pin is no choice of the person's, and any other failure is told
    const pin = await pinned($);
    if (pin !== undefined || (await hasRow($)) !== false) {
      await restore($, wasChosen, kept);
      const reason =
        pin !== undefined
          ? "your organization's managed settings set it"
          : error instanceof Error
            ? error.message
            : String(error);

      return { text: `Could not change the setting: ${reason}`, isTextDisplayOnly: true };
    }
    await keep($, asked);
    value = asked;
    isKept = true;
  }
  await update($, isShown, () => value);

  const said = value ? 'Skill band shown.' : 'Skill band hidden in every session; /skill-band on shows it again.';
  return {
    text: isKept ? `${said} /config has no row for it here, so skill-band keeps the choice itself.` : said,
    isTextDisplayOnly: true,
  };
}

// Puts a choice in the setting's place, or none, and returns the one the store kept before
async function keep($: EngineInterface, choice: boolean | undefined): Promise<boolean | undefined> {
  const before = await $.store.get(CHOICE_KEY).catch(() => undefined);
  await (choice === undefined ? $.store.delete(CHOICE_KEY) : $.store.set(CHOICE_KEY, choice)).catch(() => undefined);

  return typeof before === 'boolean' ? before : undefined;
}

// Puts back what the store held before a change that did not come through: whether the person had switched the row,
// and the choice kept in the setting's place
async function restore($: EngineInterface, wasChosen: boolean, kept: boolean | undefined) {
  if (!wasChosen) {
    await $.store.delete(CHOSEN_KEY).catch(() => undefined);
  }
  await keep($, kept);
}

// Whether a choice the store keeps stands in for the setting: /config has no row for it, and the organization's
// managed settings pin no value for it
async function standsIn($: EngineInterface): Promise<boolean> {
  return (await hasRow($)) === false && (await pinned($)) === undefined;
}

// Whether /config has a row for the setting, which Claude Code leaves out in some sessions of a mod an organization's
// managed settings enable; undefined where the rows cannot be listed
async function hasRow($: EngineInterface): Promise<boolean | undefined> {
  try {
    return (await $.config.list()).some(row => row.key === 'skill-band.isShown');
  } catch {
    return undefined;
  }
}

// The value the organization's managed settings pin the setting to, under whichever marketplace the mod comes from
async function pinned($: EngineInterface): Promise<boolean | undefined> {
  try {
    const configs = await $.settings.read({ key: 'pluginConfigs', source: 'policy' });
    if (typeof configs !== 'object' || configs === null) {
      return undefined;
    }
    for (const [id, config] of Object.entries(configs)) {
      const value = (config as { options?: { isShown?: unknown } } | null)?.options?.isShown;
      if ((id === 'skill-band' || id.startsWith('skill-band@')) && typeof value === 'boolean') {
        return value;
      }
    }
  } catch {
    // Unread, the managed settings hold the person's choice back no more than the engine does
  }

  return undefined;
}

// The person's own prompt: typed in Claude Code, sent through Remote Control or by an SDK host such as an editor's
// extension, or unstamped and not hidden
function isPersonsPrompt(e: PromptSubmitInput): boolean {
  const { kind } = e.origin;
  return kind === 'composer' || kind === 'bridge' || kind === 'sdk' || (kind === 'unclassified' && e.isMeta !== true);
}

// Takes up the conversation the session runs now: the skills its transcript loaded join those this process saw.
// While it has no messages yet a later look takes it up
async function adopt($: EngineInterface): Promise<Adopted> {
  const id = await $.session.id();
  if (id === (await read($, conversation))) {
    return 'same';
  }

  // A row left as this process saw it, should its messages not be read
  const found = await rebuild($).catch(() => []);
  if (found === null) {
    return 'empty';
  }
  await update($, conversation, () => id);
  await update($, skills, list => merge(found, list));

  return 'taken';
}

// After a resume, looks until the session runs under the resumed conversation's id; the next turn looks too
function follow($: EngineInterface, tries = 0) {
  $.clock.after(FOLLOW_MS, () => {
    adopt($)
      .then(found => {
        if (found !== 'taken' && tries + 1 < FOLLOW_TRIES) {
          follow($, tries + 1);
        }
      })
      .catch(() => undefined);
  });
}

// Where no expansion is heard, a skill typed as /name counts once a turn that started after it has ended: it
// expanded in that turn. A command the session lists as no skill is left out. Returns the skills it added
async function loadTyped($: EngineInterface, typed: Typed[]): Promise<SkillInfo[]> {
  const latest = await read($, turn);
  const due = typed.filter(t => t.turn < latest);
  if (due.length === 0) {
    return [];
  }

  for (const t of due) {
    typed.splice(typed.indexOf(t), 1);
  }
  const resolve = await resolver($);
  const loaded: SkillInfo[] = [];
  for (const t of due) {
    const info = resolve(t.name);
    if (info !== null) {
      await add($, info);
      loaded.push(info);
    }
  }

  return loaded;
}

// A skill loaded while no turn runs belongs to the turn about to start
async function add($: EngineInterface, info: SkillInfo) {
  const latest = await read($, turn);
  const at = (await read($, working)) ? latest : latest + 1;
  // By the full name: a personal docx is another skill than a plugin's
  await update($, skills, list => {
    const index = list.findIndex(entry => entry.name === info.name);
    if (index < 0) {
      return [...list, { ...info, count: 1, turn: at }];
    }

    return list.map((entry, i) => (i === index ? { ...entry, ...info, count: entry.count + 1, turn: at } : entry));
  });
}

function newRunId(): string {
  return `run-${Math.random().toString(36).slice(2, 10)}`;
}

async function start($: EngineInterface, info: SkillInfo, agentId: string, state: SkillRun['state'], id: string) {
  await update($, runs, list => [...list, { ...info, id, agentId, state }]);
}

// What the Skill call answered outweighs the guess by order: the run goes on in that agent, or has ended, failed
// when the call says the skill did not complete
async function settle($: EngineInterface, id: string, agentId: string, isBackground: boolean, isFailed: boolean) {
  await update($, runs, list =>
    list.map(run => {
      if (run.id !== id) {
        return run;
      }

      const isSameAgent = run.agentId === agentId;
      if (isFailed) {
        return { ...run, agentId, state: isSameAgent && run.state === 'stopped' ? run.state : 'failed' };
      }
      if (isBackground) {
        return { ...run, agentId, state: isSameAgent ? run.state : 'running' };
      }

      return { ...run, agentId, state: isSameAgent && run.state !== 'running' ? run.state : 'done' };
    }),
  );
}

// A run whose agent has ended keeps the outcome it ended with
async function fail($: EngineInterface, id: string) {
  await update($, runs, list =>
    list.map(run => (run.id === id && run.state === 'running' ? { ...run, state: 'failed' as const } : run)),
  );
}

async function discard($: EngineInterface, id: string) {
  await update($, runs, list => list.filter(run => run.id !== id));
}

// An agent's last turn ends a run that is still running; its notification is the final word
async function end($: EngineInterface, agentId: string, state: SkillRun['state'], isFinal: boolean) {
  const ends = (run: SkillRun) => run.agentId === agentId && (run.state === 'running' || isFinal);
  const list = await read($, runs);
  if (list.some(run => ends(run) && run.state !== state)) {
    await update($, runs, all => all.map(run => (ends(run) ? { ...run, state } : run)));
  }
}

// The agents a background task's notification names, and how each ended
function notified(text: string): [string, SkillRun['state']][] {
  const out: [string, SkillRun['state']][] = [];
  for (const block of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const body = block[1] ?? '';
    const agentId = /<task-id>\s*([^<\s]+)\s*<\/task-id>/.exec(body)?.[1];
    const state = REPORTED[/<status>\s*([^<\s]+)\s*<\/status>/.exec(body)?.[1] ?? ''];
    if (agentId !== undefined && state !== undefined) {
      out.push([agentId, state]);
    }
  }

  return out;
}

async function clearEnded($: EngineInterface) {
  const list = await read($, runs);
  if (list.some(run => run.state !== 'running')) {
    await update($, runs, all => all.filter(run => run.state === 'running'));
  }
}

function outcome(e: TurnCompleteInput): SkillRun['state'] {
  if (e.isAborted || e.reason === 'aborted') {
    return 'stopped';
  }

  return e.reason === 'answer' ? 'done' : 'failed';
}

function describe(e: SkillPromptInput): SkillInfo {
  const description = e.frontmatter.description;

  return {
    name: e.skill,
    source: e.source,
    ...(e.pluginName === undefined ? {} : { pluginName: e.pluginName }),
    ...(typeof description === 'string' && description.trim() !== ''
      ? { description: description.replace(/\s+/g, ' ').trim() }
      : {}),
  };
}

async function cache($: EngineInterface): Promise<Record<string, Cached>> {
  const stored = await $.store.get(STORE_KEY);
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) {
    return {};
  }

  const out: Record<string, Cached> = {};
  for (const [name, value] of Object.entries(stored as Record<string, unknown>)) {
    const info = value as Partial<Cached> | null;
    if (typeof info?.source === 'string') {
      out[name] = {
        name,
        source: info.source,
        ...(typeof info.pluginName === 'string' ? { pluginName: info.pluginName } : {}),
        ...(typeof info.description === 'string' ? { description: info.description } : {}),
        ...(info.isFork === true ? { isFork: true } : {}),
      };
    }
  }

  return out;
}

// Learns what a skill is, and whether it forks: told, or as the cache knew it
async function remember($: EngineInterface, skill: SkillInfo, isFork?: boolean) {
  const known = await cache($);
  const wasFork = known[skill.name]?.isFork === true;
  delete known[skill.name];
  const entry: Cached = (isFork ?? wasFork) ? { ...info(skill), isFork: true } : info(skill);
  // The newest last, so the oldest go first once the cache is full
  const kept = [...Object.entries(known), [skill.name, entry] as const].slice(-STORE_MAX);
  await $.store.set(STORE_KEY, Object.fromEntries(kept));
}

// A Skill call's skill, where no expansion told what it is
async function lookup($: EngineInterface, name: string): Promise<SkillInfo> {
  const bare = name.replace(/^\//, '');

  return (await resolver($))(bare) ?? { name: bare, source: 'unknown' };
}

// Which skill a name is: the session's listing says, and the cache adds the description it learned of that very
// skill, else the line the typeahead shows for it. A skill the listing does not have is what the cache knows by its
// exact name, as the cache holds what every project's sessions learned; null for a name that is no skill
async function resolver($: EngineInterface): Promise<(name: string) => SkillInfo | null> {
  const known = await cache($);
  const listed = new Map<string, SkillInfo>();
  try {
    const { context } = await $.session.usage({ breakdown: 'summary' });
    for (const skill of context.breakdown?.skills?.skillFrontmatter ?? []) {
      listed.set(skill.name, {
        name: skill.name,
        source: skill.source,
        ...(skill.pluginName === undefined ? {} : { pluginName: skill.pluginName }),
      });
    }
  } catch {
    // Without the listing only the skills this machine has seen are told apart from other commands
  }
  const lines = new Map<string, string>();
  try {
    for (const command of await $.command.list()) {
      const line = command.description.replace(/\s+/g, ' ').trim();
      if (line !== '') {
        lines.set(command.name, line);
      }
    }
  } catch {
    // A skill this machine has not learned goes without a description
  }

  return name => {
    const bare = name.replace(/^\//, '');
    const listing = listed.get(bare) ?? [...listed.values()].find(skill => isSame(skill.name, bare));
    if (listing === undefined) {
      const cached = known[bare];

      return cached === undefined ? null : info(cached);
    }

    const learned = known[listing.name];
    const isLearned =
      learned?.description !== undefined &&
      learned.source === listing.source &&
      learned.pluginName === listing.pluginName;
    const description = isLearned ? learned.description : (lines.get(listing.name) ?? lines.get(bare));

    return description === undefined ? listing : { ...listing, description };
  };
}

// The transcript's skills, then those this process saw that it does not hold; a skill in both keeps what this
// process saw, with the higher count
function merge(found: SkillEntry[], list: SkillEntry[]): SkillEntry[] {
  const out = found.map(entry => {
    const seen = list.find(e => e.name === entry.name);

    return seen === undefined ? entry : { ...entry, ...seen, count: Math.max(entry.count, seen.count) };
  });

  return out.concat(list.filter(entry => !found.some(f => f.name === entry.name)));
}

// The skills a conversation loaded, from its messages: the Skill calls of the main loop and the typed /names; null
// while it has none
async function rebuild($: EngineInterface): Promise<SkillEntry[] | null> {
  const messages = await $.session.messages();
  if (messages.length === 0) {
    return null;
  }
  const known = await cache($);
  const resolve = await resolver($);

  const found: SkillEntry[] = [];
  const bump = (info: SkillInfo) => {
    const entry = found.find(e => e.name === info.name);
    if (entry === undefined) {
      found.push({ ...info, count: 1, turn: 0 });
    } else {
      entry.count += 1;
    }
  };

  // A Skill call's own command row, where the transcript keeps one, is not a second load. One response may come as
  // several rows, one per tool call: their calls are collected together
  let called: string[] = [];
  let isAfterAssistant = false;
  for (const message of messages) {
    if (message.role === 'assistant') {
      if (!isAfterAssistant) {
        called = [];
      }
      isAfterAssistant = true;
      for (const use of message.toolUses) {
        if (use.tool !== 'Skill' || use.isError === true) {
          continue;
        }

        const result = (use.result ?? {}) as { success?: unknown; status?: unknown; commandName?: unknown };
        if (result.success === false || result.status === 'forked') {
          continue;
        }

        const name =
          typeof result.commandName === 'string' && result.commandName !== '' ? result.commandName : use.input.skill;
        if (typeof name === 'string' && name !== '') {
          called.push(name);
          bump(resolve(name) ?? { name: name.replace(/^\//, ''), source: 'unknown' });
        }
      }
      continue;
    }
    isAfterAssistant = false;

    // A command's own row opens with its tags; the same tags pasted or quoted in a message (a task's report) are none
    const match = /^\s*<command-(?:name|message)>/.test(message.text)
      ? /<command-name>\/?([^<\s]+)<\/command-name>/.exec(message.text)
      : null;
    if (match === null) {
      continue;
    }

    const name = match[1] ?? '';
    const index = called.findIndex(c => isSame(c, name));
    if (index >= 0) {
      called.splice(index, 1);
      continue;
    }

    const skill = resolve(name);
    if (skill !== null && known[skill.name]?.isFork !== true) {
      bump(skill);
    }
  }

  return found;
}

// The band's names: the loaded skills, then the runs. A plugin's prefix is left out, unless two names shown would
// then read alike
function itemize(loaded: SkillEntry[], started: SkillRun[], latest: number): Item[] {
  const counts = new Map<string, number>();
  for (const name of new Set([...loaded, ...started].map(s => s.name))) {
    counts.set(short(name), (counts.get(short(name)) ?? 0) + 1);
  }
  const label = (name: string) => ((counts.get(short(name)) ?? 0) > 1 ? name : short(name));

  const items: Item[] = loaded.map(entry => ({
    ...info(entry),
    key: `skill:${entry.name}`,
    isRun: false,
    label: label(entry.name),
    count: entry.count,
    look: entry.turn >= latest && entry.turn > 0 ? 'fresh' : 'loaded',
    details: `${origin(entry)}${entry.count > 1 ? `, loaded ${entry.count} times into the context` : ''}`,
  }));

  return items.concat(
    started.map(run => ({
      ...info(run),
      key: `run:${run.id}`,
      isRun: true,
      label: label(run.name),
      count: 1,
      look: run.state,
      details: `${origin(run)}, ${MARKS[run.state].words}`,
    })),
  );
}

function info(skill: SkillInfo): SkillInfo {
  return {
    name: skill.name,
    source: skill.source,
    ...(skill.pluginName === undefined ? {} : { pluginName: skill.pluginName }),
    ...(skill.description === undefined ? {} : { description: skill.description }),
  };
}

function origin(skill: SkillInfo): string {
  return skill.source === 'plugin'
    ? `skill of the plugin ${skill.pluginName ?? 'unknown'}`
    : (ORIGINS[skill.source] ?? `skill (${skill.source})`);
}

function summary(item: Item): string {
  const description = item.description === undefined ? '' : `: ${item.description}`;

  return `${item.name} (${item.details})${description}`;
}

// One pill: filled while its skill is fresh, tinted with an outline afterwards; a run's outline is dashed and moves
// while it runs, and an ended run's fades behind its outcome. Its title is the tooltip, and it brightens under the
// pointer, where the picture is drawn interactive
function pill(item: Item): { source: string; width: number } {
  const mark = item.isRun ? MARKS[item.look as SkillRun['state']] : undefined;
  const text = item.count > 1 ? `${item.label} ×${item.count}` : item.label;
  const chars = [...text].length + (mark === undefined ? 0 : 2);
  const width = Math.ceil(chars * PILL_CHAR_W + 2 * PILL_PAD);
  const color = HEX[item.source] ?? HEX_OTHER;
  const r = PILL_H / 2;
  const outline = `x="0.5" y="${PILL_MARGIN + 0.5}" width="${width - 1}" height="${PILL_H - 1}" rx="${r - 0.5}"`;
  let shape: string;
  let ink = color;
  let style = '';

  if (item.look === 'fresh') {
    shape = `<rect y="${PILL_MARGIN}" width="${width}" height="${PILL_H}" rx="${r}" fill="${color}"/>`;
    ink = '#ffffff';
    style = ' font-weight="600"';
  } else if (item.look === 'loaded') {
    shape = `<rect ${outline} fill="${color}" fill-opacity="0.16" stroke="${color}" stroke-opacity="0.7"/>`;
  } else if (item.look === 'running') {
    shape =
      `<rect ${outline} fill="${color}" fill-opacity="0.08" stroke="${color}" stroke-dasharray="4 3">` +
      `<animate attributeName="stroke-dashoffset" from="0" to="-7" dur="0.7s" repeatCount="indefinite"/></rect>`;
    style = ' font-style="italic"';
  } else {
    shape = `<rect ${outline} fill="none" stroke="${color}" stroke-opacity="0.35"/>`;
    style = ' fill-opacity="0.7"';
  }

  const lead = mark === undefined ? '' : `<tspan fill="${mark.hex ?? color}">${mark.glyph}</tspan> `;
  const source =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${PILL_BOX_H}" ` +
    `viewBox="0 0 ${width} ${PILL_BOX_H}">` +
    `<title>${escapeXml(summary(item))}</title>${PILL_STYLE}` +
    shape +
    `<text x="${width / 2}" y="${PILL_BOX_H / 2}" text-anchor="middle" dominant-baseline="central" ` +
    `font-family="${PILL_FONTS}" ` +
    `font-size="${PILL_FONT}"${style} fill="${ink}">${lead}${escapeXml(text)}</text></svg>`;

  return { source, width };
}

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

function short(name: string): string {
  const bare = name.replace(/^\//, '');

  return bare.slice(bare.lastIndexOf(':') + 1);
}

// Two names of one skill: alike, or alike past a plugin's prefix that only one of them carries
function isSame(a: string, b: string): boolean {
  const x = a.replace(/^\//, '');
  const y = b.replace(/^\//, '');
  if (x === y) {
    return true;
  }

  return !(x.includes(':') && y.includes(':')) && short(x) === short(y);
}
