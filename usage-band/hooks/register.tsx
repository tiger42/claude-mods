import { atom, read, update } from 'claude-code';
import type { BoxProps, CommandRunResult, EngineInterface, Register, RenderElement, Timer } from 'claude-code';

import type { UsageReading, UsageWindow } from '../types';

// The latest reading this session knows, from its own responses or another session's
const reading = atom({ plugin: 'usage-band', key: 'reading' } as const, null);
// Whether the bars are drawn: the plugin's setting, which /usage-band switches
const isShown = atom({ plugin: 'usage-band', key: 'isShown' } as const, true);

// Every session writes its readings here, so a fresh session starts with the last one
const STORE_KEY = 'reading';
// Whether the person has switched the bars themselves, kept across sessions: until then an organization's preset
// decides whether they show
const CHOSEN_KEY = 'isChosen';
// The person's choice where /config has no row for the setting, as in some sessions of a mod an organization's
// managed settings enable: the store keeps it in the setting's place, across sessions
const CHOICE_KEY = 'isShownChoice';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const STALE_AFTER = 15 * MINUTE;

// How long each window runs: places the pace marker and drives the forecast
const SPANS: Record<string, number> = { five_hour: 5 * HOUR, seven_day: 7 * DAY };
const ORDER = ['five_hour', 'seven_day'];
const PILLS: Record<string, { label: string; color: string }> = {
  five_hour: { label: ' 5-hour ', color: '#7c3aed' },
  seven_day: { label: ' Weekly ', color: '#0369a1' },
};

// The bar's colors from empty to full: cyan, green, yellow, orange, rose, fuchsia
const STOPS: [number, number][] = [
  [0, 0x22d3ee],
  [0.3, 0x4ade80],
  [0.55, 0xfacc15],
  [0.75, 0xfb923c],
  [0.9, 0xf43f5e],
  [1, 0xd946ef],
];
const TRACK = 0x30303c;
const MARKER = 0xffffff;
const DEFAULT = 0x01000000;
const SPACE = 0x20;
const BLOCK = 0x2588;
const TICK = 0x2502;
// ▏▎▍▌▋▊▉: the cell the fill ends in
const EIGHTHS = [0x258f, 0x258e, 0x258d, 0x258c, 0x258b, 0x258a, 0x2589];

// Column widths of a row: pill, percent, countdown, forecast
const PILL_W = 8;
const PCT_W = 4;
const RESET_W = 8;
const PACE_W = 22;
const MAX_BAR = 48;

// Outside the terminal the bar is an SVG: its height in CSS pixels and the track's inset from it
const BAR_H = 14;
const BAR_INSET = 2;

// The room VS Code keeps above the bars under another mod's row
const GAP_PX = 7;
const GAP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="${GAP_PX}"/>`;

// The desktop and VS Code lay the row out themselves: the bar grows from its least width into the room the figures
// leave. Their bodyColumns can count wider cells than the layout's (VS Code), so it only decides whether the forecast fits
const SVG_GAP = 1;
const SVG_MIN_BAR = 10;
// A proportional "100%" runs wider than four cells
const SVG_PCT_W = PCT_W + 1;
const SVG_RESET_W = 10;
const SVG_PACE_W = 18;
// The row's columns at their least widths, in order: the forecast shows where they all fit with the gaps between them
const SVG_COLUMNS = [PILL_W, SVG_MIN_BAR, SVG_PCT_W, SVG_RESET_W, SVG_PACE_W];
const SVG_PACE_FROM = SVG_COLUMNS.reduce((sum, w) => sum + w, 0) + (SVG_COLUMNS.length - 1) * SVG_GAP;
// They draw an SVG with no width of their own 300 px wide, and one wider than its box as wide as the box. That width
// goes on the element: a width in the markup makes them scale the drawing, which blurs its pixel lengths
const SVG_WIDEST = 4096;

type Bar = { key: string; width: number; used: number; marker: number | null };
type Row = {
  kind: string;
  label: string;
  pill: string;
  used: number;
  tip: string;
  reset: string;
  elapsed: number | null;
  pace: { text: string; color: string } | null;
};

// What the band drew last, for the shimmer to repaint
let site: { requestId: string; bars: Bar[] } | null = null;
let shimmer: Timer | null = null;
let frame = 0;
const turns = new Set<string>();

export const register: Register = (on, options) => {
  // Per surface, whether another mod's row stands above this one in the band
  const isBelow = new Map<string, boolean>();

  on('session.start', async ($, e, next) => {
    // A change of the setting reloads the module, and each load starts here. Where /config has no row for the
    // setting, a choice the store keeps stands in for it. The setting reads on until it is switched, so only an off
    // is surely the person's; their on holds once they have switched the bars themselves. Until then an
    // organization's preset decides, and the bars show where there is none
    const isChosen = (await $.store.get(CHOSEN_KEY).catch(() => undefined)) === true;
    const kept = await $.store.get(CHOICE_KEY).catch(() => undefined);
    const standing = typeof kept === 'boolean' && (await standsIn($)) ? kept : undefined;
    await update(
      $,
      isShown,
      () => standing ?? (options.isShown !== false && (isChosen || options.isShownByDefault !== false)),
    );
    await sync($);
    // Without the command the setting is still in /config. It waits for a turn to end: the setting's change reloads
    // the module
    await $.command
      .register({
        name: 'usage-band',
        description: 'Show or hide the usage band (on, off, or nothing to switch)',
        argumentHint: 'on|off',
      })
      .catch(() => undefined);
    // Picks up readings of other sessions and moves the countdowns on
    $.clock.every(30_000, () => void tick($));

    return next(e);
  });

  on('command.run', { command: 'usage-band' }, ($, e) => setShown($, e.args));

  // A switch in /config is the person's choice as much as the command: from the menu, or sent over Remote Control, as
  // the person's own hand. The setting then holds it again, in place of a choice the store kept. Both count before the
  // setting is written, since the write may reload the module in this session or another one; a change that does not
  // come through puts them back. A value the setting already holds reloads nothing, so the bars follow it here
  on('config.set', { key: 'usage-band.isShown' }, async ($, e, next) => {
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
  on('config.describe', { key: 'usage-band.isShownByDefault' }, async ($, e, next) => ({
    ...(await next(e)),
    isHidden: true,
  }));

  on('session.measure', async ($, e, next) => {
    if (e.rateLimits.length > 0) {
      const fresh: UsageReading = {
        at: await $.clock.now(),
        windows: e.rateLimits.map(w => ({
          kind: w.kind,
          percentUsed: w.percentUsed,
          ...(w.resetsAt === undefined ? {} : { resetsAt: w.resetsAt }),
        })),
      };
      await update($, reading, () => fresh);
      await $.store.set(STORE_KEY, fresh);
    }

    return next(e);
  });

  // A light runs along the filled part of the bars while Claude works
  on('turn.start', async ($, e, next) => {
    turns.add(e.turnId);
    // Hidden bars have nothing to light. The setting is read first, so no wait parts the check from the start and two
    // turns starting at once start one light
    const isLit = await read($, isShown);
    if (isLit && shimmer === null) {
      frame = 0;
      shimmer = $.clock.every(80, () => void shine($));
    }

    return next(e);
  });

  on('turn.complete', async ($, e, next) => {
    turns.delete(e.turnId);
    if (turns.size === 0 && shimmer !== null) {
      shimmer.cancel();
      shimmer = null;
      // A redraw with unchanged cells keeps the last shimmer frame: paint the plain bars back
      await settle($);
    }

    return next(e);
  });

  // The bars are this plugin's row of the band, which the engine stacks with the other plugins' rows. What the hooks
  // beneath answer for this row stays, beside the bars or under them where there is no room: engines that ask one
  // chain for the whole band hand the other plugins' drawing on that way
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const data = await read($, reading);
    if (e.props.hasSurvey || !(await read($, isShown)) || data === null || data.windows.length === 0) {
      site = null;

      return next(e);
    }

    const below = await next(e);
    const now = await $.clock.now();
    const rows = sorted(data.windows).map(w => describe(w, now));
    const { Box, Text } = $.ui.resolve(e);
    const age = now - data.at;
    let lines: RenderElement[];
    let column: BoxProps = {};

    if (e.surface === 'terminal') {
      const { Raster } = $.ui.resolve(e);
      const hasPace = e.props.bodyColumns - (PILL_W + PCT_W + RESET_W + PACE_W + 4) >= 12;
      const fixed = hasPace ? PILL_W + PCT_W + RESET_W + PACE_W + 4 : PILL_W + PCT_W + RESET_W + 3;
      const width = Math.max(6, Math.min(MAX_BAR, e.props.bodyColumns - fixed));
      const drawn = rows.map(row => ({
        row,
        bar: {
          key: `bar-${row.kind}`,
          width,
          used: row.used,
          marker: row.elapsed === null ? null : Math.min(width - 1, Math.floor(row.elapsed * width)),
        },
      }));
      // Only the terminal's Rasters take the shimmer's frames
      site = { requestId: e.requestId, bars: drawn.map(line => line.bar) };
      lines = drawn.map(({ row, bar }) => (
        <Box flexDirection="row" gap={1}>
          <Text backgroundColor={row.pill} color="#ffffff" bold>
            {row.label}
          </Text>
          <Raster key={bar.key} columns={width} rows={1} cells={cells(bar, null)} />
          <Text color={row.tip} bold>
            {`${Math.round(row.used)}%`.padStart(PCT_W)}
          </Text>
          <Text dimColor>{row.reset.padEnd(RESET_W)}</Text>
          {hasPace && row.pace !== null && <Text color={row.pace.color}>{row.pace.text}</Text>}
        </Box>
      ));
    } else {
      // Every other surface (the desktop, VS Code) draws the bar as an SVG
      const { Svg } = $.ui.resolve(e);
      const hasPace = e.props.bodyColumns >= SVG_PACE_FROM;
      // The rows span the band, so the bars have room to grow into
      column = { flexGrow: 1, alignItems: 'stretch' };
      lines = rows.map(row => (
        // The desktop and VS Code set a proportional font and fold runs of spaces: boxes of fixed width keep the columns
        <Box flexDirection="row" alignItems="center" gap={SVG_GAP}>
          <Box width={PILL_W} justifyContent="center" backgroundColor={row.pill}>
            <Text color="#ffffff" bold>
              {row.label.trim()}
            </Text>
          </Box>
          {/* The SVG fills its box, and both boxes grow alike, as the boxes beside them are equally wide */}
          <Box key={`bar-${row.kind}`} width={SVG_MIN_BAR} flexGrow={1}>
            <Svg source={svg(row)} alt={describeBar(row)} width={SVG_WIDEST} height={BAR_H} />
          </Box>
          <Box minWidth={SVG_PCT_W} justifyContent="flex-end">
            <Text color={row.tip} bold>{`${Math.round(row.used)}%`}</Text>
          </Box>
          <Box minWidth={SVG_RESET_W}>
            <Text dimColor>{row.reset}</Text>
          </Box>
          {hasPace && (
            <Box minWidth={SVG_PACE_W}>{row.pace !== null && <Text color={row.pace.color}>{row.pace.text}</Text>}</Box>
          )}
        </Box>
      ));
    }

    const band = (
      <Box flexDirection="row" flexWrap="wrap" justifyContent="space-between" columnGap={1}>
        <Box flexDirection="column" {...column}>
          {lines}
          {age > STALE_AFTER && (
            <Text dimColor italic>
              As of {duration(age)} ago · updates with the next response
            </Text>
          )}
        </Box>
        {below}
      </Box>
    );
    if (e.surface !== 'vscode' || isBelow.get(e.surface) !== true) {
      return band;
    }

    // VS Code stacks the band's rows with no room between them, and spaces a Box only by whole lines: an empty
    // picture keeps some room from the row above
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
      const isNow = e.props.rows.findIndex(row => row.plugin === 'usage-band') > 0;
      if (isBelow.get(e.surface) !== isNow) {
        isBelow.set(e.surface, isNow);
        $.ui.invalidate('ui.render');
      }
    }

    return next(e);
  });
};

async function tick($: EngineInterface) {
  await sync($);
  $.ui.invalidate('ui.render');
}

// Takes the stored reading when it is newer than the one this session holds
async function sync($: EngineInterface) {
  const stored = asReading(await $.store.get(STORE_KEY));
  const current = await read($, reading);
  if (stored !== null && (current === null || stored.at > current.at)) {
    await update($, reading, () => stored);
  }
}

async function shine($: EngineInterface) {
  if (site === null) {
    return;
  }

  frame += 1;
  const { requestId, bars } = site;
  for (const [index, bar] of bars.entries()) {
    const fill = (Math.min(bar.used, 100) / 100) * bar.width;
    if (fill < 1) {
      continue;
    }

    // The turn may have ended while the bar before was painted
    if (shimmer === null) {
      return;
    }

    const sweep = Math.ceil(fill) + 10;
    const head = ((frame + index * 5) % sweep) - 4;
    await $.ui.blit({ requestId, key: bar.key, cells: cells(bar, head), columns: bar.width, rows: 1 });
  }
}

async function settle($: EngineInterface) {
  if (site === null) {
    return;
  }

  const { requestId, bars } = site;
  for (const bar of bars) {
    await $.ui.blit({ requestId, key: bar.key, cells: cells(bar, null), columns: bar.width, rows: 1 });
  }
}

function asReading(value: unknown): UsageReading | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }

  const { at, windows } = value as Partial<UsageReading>;
  if (typeof at !== 'number' || !Array.isArray(windows)) {
    return null;
  }

  return { at, windows: windows.filter(w => typeof w?.kind === 'string' && typeof w.percentUsed === 'number') };
}

function sorted(windows: UsageWindow[]): UsageWindow[] {
  const rank = (kind: string) => (ORDER.includes(kind) ? ORDER.indexOf(kind) : ORDER.length);

  return [...windows].sort((a, b) => rank(a.kind) - rank(b.kind));
}

function describe(w: UsageWindow, now: number): Row {
  const pill = PILLS[w.kind] ?? {
    label: ` ${w.kind
      .replace(/_/g, ' ')
      .slice(0, PILL_W - 2)
      .padEnd(PILL_W - 2)} `,
    color: '#475569',
  };
  const left = w.resetsAt === undefined ? NaN : Date.parse(w.resetsAt) - now;
  const hasReset = left <= 0;
  const used = hasReset ? 0 : w.percentUsed;
  const span = SPANS[w.kind];
  const elapsed =
    span === undefined || Number.isNaN(left) || hasReset ? null : Math.min(1, Math.max(0, 1 - left / span));

  return {
    kind: w.kind,
    label: pill.label,
    pill: pill.color,
    used,
    tip: hex(colorAt(Math.min(used, 100) / 100)),
    reset: hasReset ? '↻ reset' : Number.isNaN(left) ? '' : `↻ ${duration(left)}`,
    elapsed,
    pace: hasReset ? null : forecast(used, elapsed, span),
  };
}

// Where the window ends up at the current rate: the share at reset, or when it runs full
function forecast(used: number, elapsed: number | null, span: number | undefined) {
  if (used >= 100) {
    return { text: '■ Limit reached', color: '#f43f5e' };
  }

  if (elapsed === null || span === undefined || elapsed < 0.03 || used < 1) {
    return null;
  }

  const projected = used / elapsed;
  if (projected <= 100) {
    return { text: `→ ~${Math.round(projected)}% at reset`, color: projected < 80 ? '#4ade80' : '#facc15' };
  }

  return { text: `▲ full in ${duration(((100 - used) / used) * elapsed * span)}`, color: '#fb923c' };
}

function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes < 60) {
    return `${minutes}m`;
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
  }

  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

// One row of Raster cells: the gradient up to the fill, the track after it, the pace marker
function cells(bar: Bar, head: number | null): string {
  const words = new Uint32Array(bar.width * 3);
  const fill = (Math.min(bar.used, 100) / 100) * bar.width;
  const whole = Math.floor(fill);
  const eighths = Math.round((fill - whole) * 8);

  for (let i = 0; i < bar.width; i++) {
    const color = glow(colorAt(bar.width > 1 ? i / (bar.width - 1) : 1), i, head);
    let glyph = SPACE;
    let fg = DEFAULT;
    let bg = TRACK;

    if (i < whole || (i === whole && eighths === 8)) {
      glyph = BLOCK;
      fg = color;
      bg = color;
    } else if (i === whole && eighths > 0) {
      glyph = EIGHTHS[eighths - 1] ?? BLOCK;
      fg = color;
    }

    if (i === bar.marker) {
      glyph = TICK;
      fg = MARKER;
    }

    words.set([glyph, fg, bg], i * 3);
  }

  return base64(new Uint8Array(words.buffer));
}

// The SVG bar: the gradient up to the fill over a track, the pace marker a white line with a dark edge that shows in either theme.
// With no viewBox it is drawn unscaled at the width its box gives it: lengths along the bar in percent, the rest in
// pixels that stay sharp
function svg(row: Row): string {
  const track = BAR_H - 2 * BAR_INSET;
  const stops = STOPS.map(([at, color]) => `<stop offset="${at}" stop-color="${hex(color)}"/>`).join('');
  // A nested svg places the marker at a share of the width and draws its lines in pixels from there, shifted so that
  // its 3 px move along the width less 3 px: whole at either end
  const marker =
    row.elapsed === null
      ? ''
      : `<svg x="${percent(row.elapsed)}" overflow="visible">` +
        `<rect x="${round(-3 * row.elapsed)}" width="3" height="${BAR_H}" rx="1" fill="#1e1e2a" fill-opacity="0.6"/>` +
        `<rect x="${round(1 - 3 * row.elapsed)}" y="1" width="1" height="${BAR_H - 2}" fill="#ffffff"/></svg>`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="${BAR_H}">` +
    `<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="100%" y2="0">${stops}</linearGradient>` +
    `<clipPath id="c"><rect y="${BAR_INSET}" width="100%" height="${track}" rx="${track / 2}"/></clipPath></defs>` +
    `<g clip-path="url(#c)"><rect width="100%" height="${BAR_H}" fill="#8b8ba0" fill-opacity="0.3"/>` +
    `<rect width="${percent(Math.min(row.used, 100) / 100)}" height="${BAR_H}" fill="url(#g)"/></g>${marker}</svg>`
  );
}

function describeBar(row: Row): string {
  const elapsed = row.elapsed === null ? '' : `, ${Math.round(row.elapsed * 100)}% of the window elapsed`;

  return `${row.label.trim()}: ${Math.round(row.used)}% used${elapsed}`;
}

function percent(share: number): string {
  return `${round(share * 100)}%`;
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

function colorAt(t: number): number {
  let from = 0;
  let start = 0;
  for (const [to, end] of STOPS) {
    if (t <= to) {
      return to === from ? end : mix(start, end, (t - from) / (to - from));
    }
    from = to;
    start = end;
  }

  return start;
}

function glow(color: number, i: number, head: number | null): number {
  if (head === null) {
    return color;
  }

  const distance = Math.abs(i - head);

  return distance >= 3 ? color : mix(color, 0xffffff, (1 - distance / 3) * 0.6);
}

function mix(a: number, b: number, t: number): number {
  const channel = (shift: number) => {
    const from = (a >> shift) & 0xff;
    const to = (b >> shift) & 0xff;

    return Math.round(from + (to - from) * t) << shift;
  };

  return channel(16) | channel(8) | channel(0);
}

function hex(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += ALPHABET.charAt((n >> 18) & 63) + ALPHABET.charAt((n >> 12) & 63);
    out += i + 1 < bytes.length ? ALPHABET.charAt((n >> 6) & 63) : '=';
    out += i + 2 < bytes.length ? ALPHABET.charAt(n & 63) : '=';
  }

  return out;
}

// /usage-band on or off, or alone to switch. The choice lives in the plugin's settings, where /config shows it too,
// and holds in every session. Where /config has no row for the setting, the store keeps the choice in its place
async function setShown($: EngineInterface, args: string): Promise<CommandRunResult> {
  const word = args.trim().toLowerCase();
  if (word !== '' && word !== 'on' && word !== 'off') {
    return { text: 'Use /usage-band on, /usage-band off, or /usage-band alone to switch.', isTextDisplayOnly: true };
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
    const set = await $.config.set({ key: 'usage-band.isShown', value: asked });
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

  const said = value ? 'Usage band shown.' : 'Usage band hidden in every session; /usage-band on shows it again.';
  return {
    text: isKept ? `${said} /config has no row for it here, so usage-band keeps the choice itself.` : said,
    isTextDisplayOnly: true,
  };
}

// Puts a choice in the setting's place, or none, and returns the one the store kept before
async function keep($: EngineInterface, choice: boolean | undefined): Promise<boolean | undefined> {
  const before = await $.store.get(CHOICE_KEY).catch(() => undefined);
  await (choice === undefined ? $.store.delete(CHOICE_KEY) : $.store.set(CHOICE_KEY, choice)).catch(() => undefined);

  return typeof before === 'boolean' ? before : undefined;
}

// Puts back what the store held before a change that did not come through: whether the person had switched the bars,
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
    return (await $.config.list()).some(row => row.key === 'usage-band.isShown');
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
      if ((id === 'usage-band' || id.startsWith('usage-band@')) && typeof value === 'boolean') {
        return value;
      }
    }
  } catch {
    // Unread, the managed settings hold the person's choice back no more than the engine does
  }

  return undefined;
}
