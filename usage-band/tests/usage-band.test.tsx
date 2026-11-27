import type { AbovePromptRow, On } from 'claude-code';
import type { Engine } from 'claude-code/testing';
import { expect, mock, test } from 'claude-code/testing';

const NOW = Date.parse('2026-10-05T12:00:00Z');
const HOUR = 3_600_000;
// The surfaces that draw the bars as SVG, and all of them
const SVG_SURFACES = ['desktop', 'vscode'] as const;
const SURFACES = ['terminal', ...SVG_SURFACES] as const;

const START = { cwd: '/tmp', surface: 'terminal', isInteractive: true } as const;
// A command the person typed
const TYPED = { origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 120 } };

const BAND = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: false,
  maxRows: 10,
  bodyColumns: 100,
  scroll: { offset: 0, bodyRows: 9 },
  view: {},
};

// 5h: 60% used one hour into the window; week: 19% used four days in
const LIMITS = [
  { kind: 'seven_day', percentUsed: 19, resetsAt: new Date(NOW + 3 * 24 * HOUR).toISOString() },
  { kind: 'five_hour', percentUsed: 60, resetsAt: new Date(NOW + 4 * HOUR).toISOString() },
];

// How the settings take a change: whether /config has a row for the setting, which a test may change on the way,
// whether the write fails although the row is there, why they refuse one, and what the organization's managed
// settings pin the setting to
type Settings = { isRowMissing: boolean; isFailing?: boolean; refuses?: string; pinned?: boolean };

// What the engine answers beneath the plugin: the session events, the command, the settings it records, and the row of
// its own (`below` stands for what a hook beneath draws there, as another plugin's band on engines that ask one chain
// for the whole band)
function beneath(on: On, below?: string, config: Settings = { isRowMissing: false }) {
  const settings: { key: string; value: unknown }[] = [];
  on('session.start', (_$, e) => ({ cwd: e.cwd }));
  on('command.register', (_$, e) => ({ value: { command: e.name } }));
  on('config.set', (_$, e) => {
    // A hook that throws is passed by, and with nothing else beneath the call rejects, as Claude Code's does for a
    // key with no row
    if (config.isRowMissing || config.isFailing === true) {
      throw new Error(`no /config row with key ${e.key}`);
    }
    if (config.refuses !== undefined) {
      return { deny: config.refuses };
    }
    settings.push({ key: e.key, value: e.value });

    return { value: e.value };
  });
  on('config.list', () => ({ value: (config.isRowMissing ? [] : [{ key: 'usage-band.isShown' }]) as never }));
  on('settings.read', (_$, e) => ({
    value:
      e.source === 'policy' && config.pinned !== undefined
        ? { pluginConfigs: { 'usage-band@tiger42': { options: { isShown: config.pinned } } } }
        : {},
  }));
  on('config.describe', (_$, e) => ({
    label: e.label,
    isHidden: e.isHidden,
    ...(e.description === undefined ? {} : { description: e.description }),
  }));
  on('session.measure', (_$, e) => ({ changed: e.changed }));
  on('ui.invalidate', () => ({ value: undefined }));
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Box, Text } = $.ui.resolve(e);

    return below === undefined ? (
      <Box />
    ) : (
      <Box>
        <Text>{below}</Text>
      </Box>
    );
  });

  return settings;
}

test('draws both windows with countdown and forecast after a measurement', async ($, on) => {
  mock.clock(on, { now: NOW });
  beneath(on);
  mock.store(on);
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true });
  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] });

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'usage-band', surface, component: 'AbovePrompt', props: BAND });
    const labels = (await ui.findAll({ type: 'Text', text: /^ ?(5-hour|Weekly) ?$/ })).map(found => found.text.trim());

    expect(labels).toEqual(['5-hour', 'Weekly']);
    expect(await ui.find({ text: /^ *60%$/ })).toBeDefined();
    expect(await ui.find({ text: /^ *19%$/ })).toBeDefined();
    expect(await ui.find({ text: /↻ 4h 00m/ })).toBeDefined();
    expect(await ui.find({ text: /↻ 3d 0h/ })).toBeDefined();
    expect(await ui.find({ text: '▲ full in 40m' })).toBeDefined();
    expect(await ui.find({ text: '→ ~33% at reset' })).toBeDefined();
    expect(await ui.find({ text: /As of/ })).toBeUndefined();

    const raster = await ui.find({ type: 'Raster', key: 'bar-five_hour' });
    const bars = await ui.findAll({ type: 'Svg' });
    if (surface === 'terminal') {
      expect(raster?.props.columns).toBe(48);
      expect(bars).toHaveLength(0);
    } else {
      expect(raster).toBeUndefined();
      // Each SVG fills a box that grows alike in both rows from the same least width, so the columns after them line up
      const boxes = await Promise.all(['bar-five_hour', 'bar-seven_day'].map(key => ui.find({ type: 'Box', key })));
      expect(boxes.map(found => [found?.props.width, found?.props.flexGrow])).toEqual([
        [10, 1],
        [10, 1],
      ]);
      // Wider than any box, so the surface draws it as wide as its box; the markup unscaled at that width
      expect(bars.map(found => found.props.width)).toEqual([4096, 4096]);
      expect(String(bars[0]?.props.source)).toContain('width="100%" height="14"');
      expect(String(bars[0]?.props.source)).not.toContain('viewBox');
      expect(bars[0]?.props.alt).toBe('5-hour: 60% used, 20% of the window elapsed');
      // 60% filled, the pace marker at 20%: shifted by 3 px × 20% so that it stays whole at either end
      expect(String(bars[0]?.props.source)).toContain('<rect width="60%"');
      expect(String(bars[0]?.props.source)).toContain('<svg x="20%" overflow="visible"><rect x="-0.6" width="3"');
      expect(String(bars[0]?.props.source)).toContain('<rect x="0.4" y="1" width="1"');
    }
  }
});

test('keeps what the hooks beneath draw in its row beside the bars', async ($, on) => {
  mock.clock(on, { now: NOW });
  beneath(on, 'palette button');
  mock.store(on);
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true });
  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] });

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'usage-band', surface, component: 'AbovePrompt', props: BAND });

    expect(await ui.find({ text: /^ ?5-hour ?$/ })).toBeDefined();
    expect(await ui.find({ type: 'Text', text: 'palette button' })).toBeDefined();
    await ui.unmount();
  }
});

// Each plugin's settled row in the band, in the order the band stacks them
function rows(...plugins: string[]): AbovePromptRow[] {
  return plugins.map(plugin => ({
    plugin,
    tree: { type: 'Box', children: [{ type: 'Text', children: [`${plugin} row`] }] },
  }));
}

test("in VS Code the bars keep a gap under another mod's row, and none at the top of the band", async ($, on) => {
  mock.clock(on, { now: NOW });
  beneath(on);
  mock.store(on);
  await $.session.start(START);
  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] });

  // The band's rows settle in the given order, then the bars are drawn: the heights of their pictures, top to bottom
  const pictures = async (surface: (typeof SVG_SURFACES)[number], order: string[]) => {
    const list = await $.ui.mount({
      plugin: 'usage-band',
      surface,
      component: 'AbovePromptList',
      props: { ...BAND, rows: rows(...order) },
    });
    await list.unmount();
    const ui = await $.ui.mount({ plugin: 'usage-band', surface, component: 'AbovePrompt', props: BAND });
    const heights = (await ui.findAll({ type: 'Svg' })).map(found => found.props.height);
    await ui.unmount();

    return heights;
  };

  expect(await pictures('vscode', ['skill-band', 'usage-band'])).toEqual([7, 14, 14]);
  expect(await pictures('vscode', ['usage-band', 'skill-band'])).toEqual([14, 14]);
  expect(await pictures('vscode', ['usage-band'])).toEqual([14, 14]);
  // The desktop app keeps room between the rows itself
  expect(await pictures('desktop', ['skill-band', 'usage-band'])).toEqual([14, 14]);
});

test('starts from the reading another session stored and says how old it is', async ($, on) => {
  mock.clock(on, { now: NOW });
  beneath(on);
  mock.store(on, { reading: { at: NOW - 2 * HOUR, windows: LIMITS } });
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true });

  const ui = await $.ui.mount({ plugin: 'usage-band', surface: 'terminal', component: 'AbovePrompt', props: BAND });

  expect(await ui.find({ text: / 60%/ })).toBeDefined();
  expect(await ui.find({ text: /As of 2h 00m ago/ })).toBeDefined();
});

test('shows a window whose reset has passed as fresh', async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  beneath(on);
  mock.store(on);
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true });
  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] });
  await clock.advance(4 * HOUR + 60_000);

  const ui = await $.ui.mount({ plugin: 'usage-band', surface: 'terminal', component: 'AbovePrompt', props: BAND });

  expect(await ui.find({ text: /↻ reset/ })).toBeDefined();
  expect(await ui.find({ text: /^ +0%$/ })).toBeDefined();
});

test('narrow band drops the forecast and shrinks the bar', async ($, on) => {
  mock.clock(on, { now: NOW });
  beneath(on);
  mock.store(on);
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true });
  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] });

  const ui = await $.ui.mount({
    plugin: 'usage-band',
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { ...BAND, bodyColumns: 50 },
  });

  expect(await ui.find({ text: /full in/ })).toBeUndefined();
  expect((await ui.find({ type: 'Raster', key: 'bar-five_hour' }))?.props.columns).toBe(27);
});

for (const surface of SVG_SURFACES) {
  test(`a narrow band on ${surface} drops the forecast and leaves the bar the room`, async ($, on) => {
    mock.clock(on, { now: NOW });
    beneath(on);
    mock.store(on);
    await $.session.start({ cwd: '/tmp', surface, isInteractive: true });
    await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] });

    const ui = await $.ui.mount({
      plugin: 'usage-band',
      surface,
      component: 'AbovePrompt',
      props: { ...BAND, bodyColumns: 31 },
    });

    expect(await ui.find({ text: /full in|at reset/ })).toBeUndefined();
    expect((await ui.find({ type: 'Box', key: 'bar-five_hour' }))?.props.flexGrow).toBe(1);
    expect(await ui.findAll({ type: 'Svg' })).toHaveLength(2);
  });
}

test('draws nothing without a reading or while a survey holds the band', async ($, on) => {
  mock.clock(on, { now: NOW });
  beneath(on);
  mock.store(on);
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true });

  const empty = await $.ui.mount({ plugin: 'usage-band', surface: 'terminal', component: 'AbovePrompt', props: BAND });
  expect(await empty.find({ text: /Weekly/ })).toBeUndefined();

  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] });
  const survey = await $.ui.mount({
    plugin: 'usage-band',
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { ...BAND, hasSurvey: true },
  });
  expect(await survey.find({ text: /Weekly/ })).toBeUndefined();
});

test('a light runs along the bars while a turn runs and stops when it ends', async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  beneath(on);
  mock.store(on);
  on('turn.start', (_$, e) => ({ turnId: e.turnId }));
  on('turn.complete', (_$, e) => ({ text: e.answer }));
  const blits: { key: string; cells: string }[] = [];
  on('ui.blit', (_$, e) => {
    if ('cells' in e) {
      blits.push({ key: e.key, cells: e.cells });
    }

    return { value: {} };
  });

  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true });
  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] });
  const ui = await $.ui.mount({ plugin: 'usage-band', surface: 'terminal', component: 'AbovePrompt', props: BAND });

  await $.turn.start({ text: 'hi', turnId: 't1' });
  await clock.advance(400);
  const keys = blits.map(blit => blit.key);
  expect(keys).toContain('bar-five_hour');
  expect(keys).toContain('bar-seven_day');

  await $.turn.complete({ answer: 'done', durationMs: 400, isAborted: false, turnId: 't1', reason: 'answer' });
  const count = blits.length;
  await clock.advance(400);
  expect(blits).toHaveLength(count);

  // A redraw with unchanged cells keeps the last blitted frame, so the plain bars must be blitted back
  for (const key of ['bar-five_hour', 'bar-seven_day']) {
    const drawn = await ui.find({ type: 'Raster', key });
    const last = blits.filter(blit => blit.key === key).at(-1);
    expect(last?.cells).toBe(drawn?.props.cells);
  }
});

test('two turns starting at once start one light', async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  beneath(on);
  mock.store(on);
  on('turn.start', (_$, e) => ({ turnId: e.turnId }));
  on('turn.complete', (_$, e) => ({ text: e.answer }));
  const blits: string[] = [];
  on('ui.blit', (_$, e) => {
    blits.push(e.key);

    return { value: {} };
  });

  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true });
  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] });
  await $.ui.mount({ plugin: 'usage-band', surface: 'terminal', component: 'AbovePrompt', props: BAND });

  await Promise.all([$.turn.start({ text: 'hi', turnId: 't1' }), $.turn.start({ text: '', turnId: 't2' })]);
  await clock.advance(400);
  // One frame each 80 ms
  expect(blits.filter(key => key === 'bar-five_hour')).toHaveLength(5);

  await Promise.all(
    ['t1', 't2'].map(turnId =>
      $.turn.complete({ answer: '', durationMs: 400, isAborted: false, turnId, reason: 'answer' }),
    ),
  );
  const count = blits.length;
  await clock.advance(400);
  expect(blits).toHaveLength(count);
});

for (const surface of SVG_SURFACES) {
  test(`the SVG bars on ${surface} have no Raster for the light to paint`, async ($, on) => {
    const clock = mock.clock(on, { now: NOW });
    beneath(on);
    mock.store(on);
    on('turn.start', (_$, e) => ({ turnId: e.turnId }));
    const blits: string[] = [];
    on('ui.blit', (_$, e) => {
      blits.push(e.key);

      return { value: {} };
    });

    await $.session.start({ cwd: '/tmp', surface, isInteractive: true });
    await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] });
    await $.ui.mount({ plugin: 'usage-band', surface, component: 'AbovePrompt', props: BAND });

    await $.turn.start({ text: 'hi', turnId: 't1' });
    await clock.advance(400);
    expect(blits).toHaveLength(0);
  });
}

const HIDDEN = { options: { isShown: false } };

test('with the setting off the bars are hidden, and the readings still come in', HIDDEN, async ($, on) => {
  mock.clock(on, { now: NOW });
  const settings = beneath(on);
  mock.store(on);
  await $.session.start(START);
  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] });

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'usage-band', surface, component: 'AbovePrompt', props: BAND });
    expect(await ui.find({ text: /5-hour/ })).toBeUndefined();
    await ui.unmount();
  }

  const shown = await $.command.run({ ...TYPED, command: 'usage-band', args: 'on' });
  expect(shown.text).toBe('Usage band shown.');
  expect(settings).toEqual([{ key: 'usage-band.isShown', value: true }]);
  const ui = await $.ui.mount({ plugin: 'usage-band', surface: 'terminal', component: 'AbovePrompt', props: BAND });
  expect(await ui.find({ text: /^ *60%$/ })).toBeDefined();
  await ui.unmount();
});

test('/usage-band alone switches the bars, and any other word changes nothing', async ($, on) => {
  mock.clock(on, { now: NOW });
  const settings = beneath(on);
  mock.store(on);
  await $.session.start(START);
  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] });

  const hidden = await $.command.run({ ...TYPED, command: 'usage-band', args: '' });
  expect(hidden.text).toBe('Usage band hidden in every session; /usage-band on shows it again.');
  const bars = await $.ui.mount({ plugin: 'usage-band', surface: 'desktop', component: 'AbovePrompt', props: BAND });
  expect(await bars.find({ type: 'Svg' })).toBeUndefined();
  await bars.unmount();

  await $.command.run({ ...TYPED, command: 'usage-band', args: '' });
  await $.command.run({ ...TYPED, command: 'usage-band', args: ' OFF ' });
  expect(settings.map(setting => setting.value)).toEqual([false, true, false]);

  const unknown = await $.command.run({ ...TYPED, command: 'usage-band', args: 'maybe' });
  expect(unknown.text).toBe('Use /usage-band on, /usage-band off, or /usage-band alone to switch.');
  expect(settings).toHaveLength(3);
});

// An organization's managed settings preset the bars hidden
const PRESET_HIDDEN = { options: { isShownByDefault: false } };

// The session started and measured, the clock and store in place
async function measured($: Engine, on: On, stored?: Record<string, unknown>, config?: Settings) {
  mock.clock(on, { now: NOW });
  const settings = beneath(on, undefined, config);
  mock.store(on, stored);
  await $.session.start(START);
  await $.session.measure({ context: { window: 200_000 }, rateLimits: LIMITS, changed: ['rateLimits'] });

  return settings;
}

async function isDrawn($: Engine): Promise<boolean> {
  const ui = await $.ui.mount({ plugin: 'usage-band', surface: 'terminal', component: 'AbovePrompt', props: BAND });
  const found = await ui.find({ text: /^ *60%$/ });
  await ui.unmount();

  return found !== undefined;
}

test("an organization's preset hides the bars until the person shows them", PRESET_HIDDEN, async ($, on) => {
  await measured($, on);
  expect(await isDrawn($)).toBe(false);

  // The setting already reads on: alone, the command shows the bars
  const shown = await $.command.run({ ...TYPED, command: 'usage-band', args: '' });
  expect(shown.text).toBe('Usage band shown.');
  // The next load, in this session or another, keeps them shown
  await $.session.start(START);
  expect(await isDrawn($)).toBe(true);
});

test('bars the person showed in an earlier session stay shown over the preset', PRESET_HIDDEN, async ($, on) => {
  await measured($, on, { isChosen: true });
  expect(await isDrawn($)).toBe(true);
});

// A switch of the setting in /config: from the menu, typed as /config ...=value, or another plugin's
function switched($: Engine, value: boolean, previous: boolean, kind: 'composer' | 'plugin' = 'composer') {
  return $.config.set({
    key: 'usage-band.isShown',
    value,
    previous,
    provider: { plugin: 'usage-band', tier: 'user' },
    origin: kind === 'plugin' ? { kind, name: 'other' } : { kind },
  });
}

// The setting's line in /config, as the menu would draw it
function described($: Engine, key = 'usage-band.isShown') {
  return $.config.describe({
    key,
    label: 'Show the usage band',
    isHidden: false,
    provider: { plugin: 'usage-band', tier: 'user' },
  });
}

test("a switch in /config is the person's choice too, another plugin's is not", PRESET_HIDDEN, async ($, on) => {
  await measured($, on);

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

test('/config usage-band.isShown=true shows the bars a preset hides at once', PRESET_HIDDEN, async ($, on) => {
  await measured($, on);

  // The value the setting already holds reloads nothing
  await switched($, true, true);
  expect(await isDrawn($)).toBe(true);
});

const OFF_OVER_PRESET = { options: { isShown: false, isShownByDefault: true } };

test("the person's off holds whatever the preset says", OFF_OVER_PRESET, async ($, on) => {
  await measured($, on, { isChosen: true });
  expect(await isDrawn($)).toBe(false);
});

const OFF_UNDER_PRESET = { options: { isShown: false, isShownByDefault: false } };

for (const stored of [undefined, { isChosen: true }]) {
  const chosen = stored === undefined ? 'not chosen' : 'chosen';

  test(`the person's off holds under a preset that hides, ${chosen}`, OFF_UNDER_PRESET, async ($, on) => {
    await measured($, on, stored);

    expect(await isDrawn($)).toBe(false);
  });
}

test('/config leaves the preset out and shows the setting', async ($, on) => {
  await measured($, on);

  expect((await described($, 'usage-band.isShownByDefault')).isHidden).toBe(true);
  const setting = await described($);
  expect(setting.isHidden).toBe(false);
});

// Claude Code shows no /config row for the setting
const KEPT = ' /config has no row for it here, so usage-band keeps the choice itself.';

test('without a /config row the command shows bars the preset hides, and that holds', PRESET_HIDDEN, async ($, on) => {
  await measured($, on, undefined, { isRowMissing: true });
  expect(await isDrawn($)).toBe(false);

  const shown = await $.command.run({ ...TYPED, command: 'usage-band', args: 'on' });
  expect(shown.text).toBe(`Usage band shown.${KEPT}`);
  expect(await isDrawn($)).toBe(true);
  await $.session.start(START);
  expect(await isDrawn($)).toBe(true);
});

test('without a /config row the command hides the bars, and that holds', async ($, on) => {
  await measured($, on, undefined, { isRowMissing: true });

  const hidden = await $.command.run({ ...TYPED, command: 'usage-band', args: 'off' });
  expect(hidden.text).toBe(`Usage band hidden in every session; /usage-band on shows it again.${KEPT}`);
  expect(await isDrawn($)).toBe(false);
  await $.session.start(START);
  expect(await isDrawn($)).toBe(false);

  // Alone, the command switches from the choice the store keeps
  await $.command.run({ ...TYPED, command: 'usage-band', args: '' });
  expect(await isDrawn($)).toBe(true);
});

test('a switch in /config takes over from a choice kept without a row', async ($, on) => {
  const config = { isRowMissing: true };
  await measured($, on, undefined, config);
  await $.command.run({ ...TYPED, command: 'usage-band', args: 'off' });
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
  const config = { isRowMissing: false };
  await measured($, on, { isShownChoice: false }, config);
  // The row is there: the setting decides
  expect(await isDrawn($)).toBe(true);

  // Without the row the kept choice stands in again
  config.isRowMissing = true;
  await $.session.start(START);
  expect(await isDrawn($)).toBe(false);
});

test('the command ends a choice kept without a row once the setting takes it', async ($, on) => {
  const config = { isRowMissing: true };
  const settings = await measured($, on, { isShownChoice: false }, config);
  expect(await isDrawn($)).toBe(false);

  config.isRowMissing = false;
  const shown = await $.command.run({ ...TYPED, command: 'usage-band', args: 'on' });
  expect(shown.text).toBe('Usage band shown.');
  expect(settings).toEqual([{ key: 'usage-band.isShown', value: true }]);
  // No choice is kept any more, also where the row is missing again
  config.isRowMissing = true;
  await $.session.start(START);
  expect(await isDrawn($)).toBe(true);
});

test('a write that fails with the row there is told, and nothing is kept', async ($, on) => {
  await measured($, on, undefined, { isRowMissing: false, isFailing: true });

  const failed = await $.command.run({ ...TYPED, command: 'usage-band', args: 'off' });
  const text = failed.text ?? '';
  expect(text.startsWith('Could not change the setting: ')).toBe(true);
  expect(text.includes('keeps the choice')).toBe(false);
  expect(await isDrawn($)).toBe(true);
  await $.session.start(START);
  expect(await isDrawn($)).toBe(true);
});

const PINNED_OFF = { options: { isShown: false } };

test('a value the organization pins holds over the choice where there is no row', PINNED_OFF, async ($, on) => {
  await measured($, on, { isShownChoice: true }, { isRowMissing: true, pinned: false });
  expect(await isDrawn($)).toBe(false);

  const refused = await $.command.run({ ...TYPED, command: 'usage-band', args: 'on' });
  expect(refused.text).toBe("Could not change the setting: your organization's managed settings set it");
  await $.session.start(START);
  expect(await isDrawn($)).toBe(false);
});

test('a switch in /config that fails without a row leaves the kept choice', async ($, on) => {
  await measured($, on, { isShownChoice: false }, { isRowMissing: true });

  await switched($, true, false).catch(() => undefined);
  await $.session.start(START);
  expect(await isDrawn($)).toBe(false);
});

test('a change the settings refuse leaves a choice kept without a row in place', async ($, on) => {
  const config = { isRowMissing: false, refuses: 'managed by the organization' };
  await measured($, on, { isShownChoice: false }, config);

  const refused = await $.command.run({ ...TYPED, command: 'usage-band', args: 'on' });
  expect(refused.text).toBe('Could not change the setting: managed by the organization');
  await switched($, true, true);
  config.isRowMissing = true;
  await $.session.start(START);
  expect(await isDrawn($)).toBe(false);
});

test('a change the settings refuse leaves the preset to decide', PRESET_HIDDEN, async ($, on) => {
  await measured($, on, undefined, { isRowMissing: false, refuses: 'managed by the organization' });

  await $.command.run({ ...TYPED, command: 'usage-band', args: 'on' });
  await switched($, true, true);
  await $.session.start(START);
  expect(await isDrawn($)).toBe(false);
});
