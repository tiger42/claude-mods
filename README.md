# claude-mods

Personal [Claude Code mods](https://code.claude.com/docs/en/plugins/mods/overview), packaged as a plugin marketplace; [Install](#install) below shows how to add them.

Mods run in Claude Code: in the terminal, in the Desktop app's Code tab and in the VS Code extension, not in chat or Cowork. They need Claude Code 2.1.287 or later; the Desktop app brings its own copy, which needs 2.1.286 (`/status` in a Code tab session shows it), and the VS Code extension draws them from 2.1.299. Some mods use parts of the mod API added later and need a newer version, which their section names. They don't load in cloud sessions or in the Desktop app's WSL sessions.

## Mods

| Mod                             | What it does                                                          | Runs in                        |
| ------------------------------- | --------------------------------------------------------------------- | ------------------------------ |
| [color-chooser](#color-chooser) | Sets the session color with a click instead of `/color`               | Terminal                       |
| [skill-band](#skill-band)       | Shows which skills are loaded into the conversation                   | Terminal, Desktop app, VS Code |
| [usage-band](#usage-band)       | Shows the 5-hour and weekly limits of a subscription, with a forecast | Terminal, Desktop app, VS Code |

### color-chooser

A 🎨 button in the band above the prompt opens a picker with the session colors of `/color`, so you set the color with a click instead of typing it. Terminal only: the session color tints the terminal's prompt bar and nothing in the Desktop app.

![color-chooser: the 🎨 button in the band above the prompt and the picker with its swatches](images/color-chooser.png)

The picker shows the colors as swatches, three to a row. A click on a swatch or its digit sets the color and closes the picker; Esc closes it unchanged. The current color carries a check, including one set with a typed `/color`. `/colors` opens the picker too, for when the band is collapsed.

While Claude is working, a color picked in the picker waits for the turn to end: Claude Code runs a mod's `/color` only once the session is idle, unlike a typed `/color`, which takes effect at once. Beside the 🎨 button the band says so (`● red once Claude is done`) until the color is set, a toast says it too, and in the picker its swatch carries `…`.

To skip the wait, check **Via prompt** in the picker (`p`; also under `/config` as the plugin's option). A color picked while Claude works then goes into the prompt as `/color <color>`, and Enter sets it at once; the band above the prompt (`● Press Enter to set red`) and the hint line under it say so. A draft you have typed is never replaced: with text in the prompt, the color waits for the turn as above. The last choice always stands: a `/color` typed while a pick waits is set again once the queue has run the pick.

The swatches are painted through the theme exactly as the prompt bar is, so they look the same in any color depth. With 256 colors or more the picker offers all eight colors and `default`. In 16 colors (`TERM=xterm` with no `COLORTERM`, typical over SSH) orange draws as red, blue as cyan and pink as purple, so it offers only red, green, yellow, purple, cyan and `default`; `COLORTERM=truecolor` brings the rest back if the terminal supports it. To switch it on, check that `printf '\e[38;2;217;119;87m██ orange\e[0m\n'` prints orange rather than red, then add `export COLORTERM=truecolor` to the shell profile (`~/.bashrc`) of the machine Claude Code runs on, the server when you connect over SSH, and start Claude Code anew. A session moved to the background (from the sessions overview) always runs in full color, whatever the terminal it was started from, so the picker there offers all eight.

Shares the band with other mods: Claude Code gives each mod there a row of its own and stacks them, and the button leaves its own row for the right end of the first one, beside the band's `[-]`.

### skill-band

A row above the prompt naming the skills loaded into the conversation, so you see at a glance which instructions Claude works with; a skill that runs in an agent of its own shows while it runs. Needs Claude Code 2.1.332 or later.

![skill-band: the skills loaded into the conversation, colored by source, above the prompt (CLI)](images/skill-band.png)<br>
<sub>Terminal</sub>

![skill-band: the skills loaded into the conversation as colored pills above the prompt (app)](images/skill-band-app.png)<br>
<sub>Desktop app</sub>

![skill-band: the skills loaded into the conversation as colored pills above the prompt (VS Code)](images/skill-band-vscode.png)<br>
<sub>VS Code extension</sub>

A skill counts once its text has entered the main conversation: typed as `/name`, or loaded by Claude through the Skill tool. Skills a subagent loads stay out, since their text never reaches the main conversation. The row appears with the first skill and takes no room before it. `/clear` empties it, and a resumed conversation (`--resume`, `/resume`) starts with the skills its messages loaded.

A skill that runs in an agent of its own (`context: fork` in its file, or a built-in such as `/code-review`) joins the row for as long as it runs, after the loaded skills (in the terminal set apart by ` | `): `⟳ code-review`, in italics in the terminal, a pill with a moving dashed outline in the Desktop app and VS Code. Once its agent is done the mark turns to `✓`, or to `✗` when it failed or was stopped, and the entry goes with your next prompt. Forks started by a subagent stay out here too.

In the terminal the names stand in one line, separated by ` · `, and wrap where they don't fit. In the Desktop app and in VS Code each skill is a rounded pill. The color says where a skill comes from:

| Color  | Source                                   |
| ------ | ---------------------------------------- |
| blue   | personal skill (`~/.claude/skills`)      |
| green  | project skill (`.claude/skills`)         |
| purple | plugin                                   |
| orange | built into Claude Code                   |
| amber  | MCP server                               |
| teal   | claude.ai account                        |
| indigo | managed by the organization              |

In the terminal these are the theme's own colors, so they follow a light or dark theme. The skills of the latest turn stand out: bold in the terminal, a filled pill in the Desktop app and VS Code; the others are plain, or a tinted pill with an outline. A plugin's prefix is left out (`anthropic-skills:docx` reads `docx`) unless two skills would then read alike. A count such as `docx ×2` means the skill was loaded twice: each load adds its full text to the conversation again, next to the earlier one, so the skill takes up twice the room in the context.

In the Desktop app, hovering a pill shows the skill's full name, its source and its description as a tooltip; Claude Code hands mods no description for its built-in skills. VS Code draws the pills as plain pictures, with no tooltip. In the terminal a click on a name shows the same as a toast; without mouse reporting, `ctrl+x tab` focuses the band and Enter does it.

A compaction leaves the row as it is. Claude Code stacks the row with the other mods' rows in the band, under the bars of usage-band. In the terminal, collapse the band with `ctrl+x ctrl+a`.

`/skill-band off` hides the row in every session until `/skill-band on`; `/skill-band` alone switches it. The skills are still counted while it's hidden, so it comes back up to date. The same switch is the plugin's option in `/config`. An organization can have the row start hidden for everyone who hasn't switched it yet, see [In an organization](#in-an-organization).

In a Team or Enterprise organization, Claude Code's built-in security plugin keeps some events from the mods a person installs, and says so once per session (`its skill.prompt hook was skipped`). A skill typed as `/name` then shows only once its turn is done, and one typed that runs in an agent of its own doesn't show; an admin can lift this, see [In an organization](#in-an-organization).

### usage-band

Band above the prompt showing the 5-hour and weekly rate limits of a Claude subscription, with a countdown to each reset and a forecast at the current rate. Shows nothing for API-key accounts, which have no rate-limit windows. Needs Claude Code 2.1.332 or later.

![usage-band: 5-hour and weekly limit bars above the prompt (CLI)](images/usage-band.png)<br>
<sub>Terminal</sub>

![usage-band: 5-hour and weekly limit bars above the prompt (app)](images/usage-band-app.png)<br>
<sub>Desktop app</sub>

![usage-band: 5-hour and weekly limit bars above the prompt (VS Code)](images/usage-band-vscode.png)<br>
<sub>VS Code extension</sub>

Each limit gets a gradient bar, a white tick for the time elapsed in the window, a countdown to the reset and a forecast at the current rate (`→ ~75% at reset` or `▲ full in 40m`). In the terminal a light sweeps the bars while Claude works. A new session starts from the last reading of any other session on the same machine. Claude Code gives each mod in the band a row of its own and stacks them: other mods' rows go under the bars, and the 🎨 button of color-chooser sits at the right end of their first line. In the terminal, collapse the band with `ctrl+x ctrl+a`.

How to read it:

- **White tick:** how much of the window has already passed. If the bar ends left of it, you are using the limit more slowly than it allows; right of it, faster.
- **Forecast:** the pace so far, carried forward: used ÷ share of the window elapsed.

Draws in the terminal, in the Desktop app's Code tab and in the VS Code extension; outside the terminal the bars are drawn as SVG and grow with the window into the room beside the figures.

`/usage-band off` hides the bars in every session until `/usage-band on`; `/usage-band` alone switches them. The readings still come in while they're hidden, so they come back up to date. The same switch is the plugin's option in `/config`. An organization can have the bars start hidden for everyone who hasn't switched them yet, see [In an organization](#in-an-organization).

## Install

There are two ways for yourself, and an organization's admin can [turn mods on for every member](#in-an-organization). If a computer has a mod both of your ways, Claude Code loads the command-line copy and leaves out the one from your account.

### In the Claude app

No command line needed. The mods are saved to your claude.ai account and load in every Claude Code session signed in to it, on any computer; sessions signed in with an API key or a token don't get them.

In the Desktop app, under **Customize** → **Plugins**, add `tiger42/claude-mods` as a marketplace from a repository, then add the mod and start a new Claude Code session. The app lists the marketplace as `claude-mods`; to see its mods, filter **Discover** by that **Source**. Updating, turning off and removing work from the mod's page there. [Anthropic's guide](https://claude.com/docs/plugins/overview) has the steps in detail.

### On the command line

The mods are installed on this computer only, for the terminal, the Desktop app and VS Code alike. This takes the Claude Code CLI: [install it](https://code.claude.com/docs/en/setup). On Windows, if the installer reports that `.local\bin` is not in your PATH, [add it](https://code.claude.com/docs/en/troubleshoot-install#verify-your-path) and open a new terminal.

```bash
claude plugin marketplace add tiger42/claude-mods
claude plugin install <mod>@tiger42    # for you, in every project
claude plugin disable <mod>@tiger42    # turn it off again
```

Add `--scope project` to the install to record the mod in the current repository's `.claude/settings.json`, so it's on for others working there once they install it too. Run `/reload-plugins` to load a mod into a terminal session that is already open.

To update, run `claude plugin marketplace update tiger42`, then `claude plugin update <mod>@tiger42`, and start a new session. Or let Claude Code do it: in `/plugin` in the terminal, go to **Marketplaces**, select `tiger42` and choose **Enable auto-update**.

### In an organization

An admin of a Team or Enterprise organization can turn mods on for every member in the organization's managed settings: Claude Code's managed settings in the admin settings on claude.ai, or a `managed-settings.json` on the machine. The marketplace has to come from a repository there, not from a local folder:

```json
{
  "extraKnownMarketplaces": {
    "tiger42": {
      "source": { "source": "github", "repo": "tiger42/claude-mods" },
      "autoUpdate": true
    }
  },
  "enabledPlugins": {
    "color-chooser@tiger42": true,
    "skill-band@tiger42": true,
    "usage-band@tiger42": true
  },
  "appendPlugins": ["skill-band@tiger42"]
}
```

Members can't turn the mods off then, only hide skill-band and usage-band with their commands. What the keys do:

- **`autoUpdate`:** lets Claude Code update the marketplace and its mods. It is off for any marketplace but Anthropic's own, and without it each computer keeps the version it installed first.
- **`appendPlugins`:** seats skill-band in the tier the built-in security plugin hands its events on to, so it sees every skill as it does outside an organization. Without it the mod runs ahead of the person's own mods but still behind the security plugin, which does the other mods here no harm. If you set `prependPlugins`, list `sec-default@builtin` in it: without it the security plugin is off for the whole organization! Members can't set either key in their own settings; Claude Code ignores them there.

To have skill-band and usage-band start hidden, add `isShownByDefault` to the same settings:

```json
{
  "pluginConfigs": {
    "skill-band@tiger42": { "options": { "isShownByDefault": false } },
    "usage-band@tiger42": { "options": { "isShownByDefault": false } }
  }
}
```

A row then starts hidden for everyone who hasn't switched it yet. `/skill-band on` or `/usage-band on` shows it, and that holds in every later session on that computer; until then the setting in `/config` reads on all the same. `/config` doesn't list `isShownByDefault` itself. Don't set `isShown` here instead: a value from the managed settings outranks the person's own, so the row would stay hidden for everyone.

In some sessions, such as in VS Code, Claude Code shows no `/config` row for a mod the managed settings enable; `/skill-band` and `/usage-band` then keep the choice themselves, on that computer, and say so when switched.

On a computer that also has a mod from another marketplace, Claude Code loads the organization's copy and leaves out the other one; disable that one too, so it's clear which version runs.

## Development

The checks need Node.js 20.19 or later and `claude` on the `PATH`. Install the tools once, from the repository root:

```bash
npm install
```

```bash
npm test                     # every mod's tests: claude plugin test, which runs <mod>/tests/*.test.ts(x)
npm test -- skill-band       # only the mods named; typecheck and validate take names the same way
npm run lint                 # ESLint, then Prettier's check of the formatting
npm run format               # Prettier formats, ESLint fixes what it can by itself
npm run typecheck            # tsc -p <mod>, against the declarations Claude Code wrote into the mod
npm run validate             # claude plugin validate: the marketplace, then each mod
npm run check                # all of the above
claude --plugin-dir ./<mod>  # load a working copy, hot-reloads on save
```

The code style is Prettier's, set in `.prettierrc.json`: 120 columns, single quotes, a semicolon after every statement. ESLint (`eslint.config.js`) reports a missing semicolon too, and with typescript-eslint's type-aware rules it finds promises nobody awaits or handles, type-only imports not marked as such, and comparisons with `==`. It warns where a mod uses what the engine's API has deprecated. Markdown is left out of Prettier, which would trim the spaces inside inline code such as ` · `.

An interactive session that loads a mod, such as one started with `--plugin-dir`, writes its type declarations to `<mod>/.claude-plugin/types/` and a `<mod>/tsconfig.json` that extends them (both git-ignored). `claude -p` and `claude plugin test` write none. `npm run lint` and `npm run typecheck` need them and say so for a mod that has none yet: start `claude --plugin-dir ./color-chooser --plugin-dir ./skill-band --plugin-dir ./usage-band` once and quit with `/exit`. Each Claude Code that loads a mod writes them again in its own version, and `npm run typecheck` warns while that is not the installed one.

To add a mod, create its folder, list it under `plugins` in `.claude-plugin/marketplace.json`, and add a row to the overview and a section above. The npm scripts take the mods from that list.

An install from GitHub, through the app or on the command line, tells an update by the `version` in a mod's `.claude-plugin/plugin.json`, so raise it with every change to a mod. A change outside the mod folders, such as to this README, needs no bump.

### Use a local clone as the marketplace

```bash
git clone https://github.com/tiger42/claude-mods.git ~/claude-mods
claude plugin marketplace remove tiger42   # only if added from GitHub; uninstalls its mods
claude plugin marketplace add ~/claude-mods
```

A marketplace added from a local folder loads each mod in place, so an edit or a `git pull` takes effect at the next session or `/reload-plugins`, with no update step. It registers as `tiger42` too, so only one of the two can be added at a time. On Windows, run this in PowerShell with `$HOME\claude-mods` in place of `~/claude-mods`, and keep the clone on a local disk: Claude Code refuses a marketplace on a network drive.

## License

[MIT](LICENSE)
