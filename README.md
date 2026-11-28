# claude-mods

Personal [Claude Code mods](https://code.claude.com/docs/en/plugins/mods/overview), packaged as a plugin marketplace; [Install](#install) below shows how to add them.

Mods run in Claude Code in the terminal, the Desktop app's Code tab, VS Code and on the web ([claude.ai/code](https://claude.ai/code)), not in chat, Cowork or the Desktop app's WSL sessions.

## Mods

| Mod                                                                                                                        | What it does                                                          | Runs in                             |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------- |
| <img src="color-chooser/.claude-plugin/icon.png" width="16" align="texttop" alt="">&nbsp;[color-chooser](#color-chooser) | Sets the session color with a click instead of `/color`               | Terminal                            |
| <img src="skill-band/.claude-plugin/icon.png" width="16" align="texttop" alt="">&nbsp;[skill-band](#skill-band)          | Shows which skills are loaded into the conversation                   | Terminal, Desktop app, VS Code, web |
| <img src="usage-band/.claude-plugin/icon.png" width="16" align="texttop" alt="">&nbsp;[usage-band](#usage-band)          | Shows the 5-hour and weekly limits of a subscription, with a forecast | Terminal, Desktop app, VS Code, web |

The mods' rows in the band above the prompt stack in the order the mods were installed; to move one to the bottom, uninstall it and install it again. In the terminal, `ctrl+x ctrl+a` collapses the band.

### <img src="color-chooser/.claude-plugin/icon.png" width="24" align="texttop" alt="">&nbsp;color-chooser

A 🎨 button in the band above the prompt opens a picker with the session colors of `/color`, so you set the color with a click instead of typing it. Terminal only: the session color tints the terminal's prompt bar and nothing in the Desktop app.

![color-chooser: the 🎨 button in the band above the prompt and the picker with its swatches](images/color-chooser.png)

The picker shows the colors as swatches, three to a row. A click on a swatch or its digit sets the color and closes the picker; Esc closes it unchanged. The current color carries a check, including one set with a typed `/color`. `/colors` opens the picker too, for when the band is collapsed.

While Claude is working, a picked color is set once the turn ends, unlike a typed `/color`; the band says so until then.

To skip the wait, check **Via prompt** in the picker (`p`, or the plugin's option in `/config`). A color picked while Claude works then goes into the empty prompt as `/color <color>`, and Enter sets it at once. A draft you have typed is never replaced; the color then waits for the turn.

The swatches are painted through the theme exactly as the prompt bar is, so they look the same in any color depth. With 256 colors or more the picker offers all eight colors and `default`. In 16 colors (`TERM=xterm` with no `COLORTERM`, typical over SSH) orange draws as red, blue as cyan and pink as purple, so it offers only red, green, yellow, purple, cyan and `default`; `COLORTERM=truecolor` brings the rest back if the terminal supports it. To switch it on, check that `printf '\e[38;2;217;119;87m██ orange\e[0m\n'` prints its text in an orange color, then add `export COLORTERM=truecolor` to the shell profile (`~/.bashrc`) of the machine Claude Code runs on, the server when you connect over SSH, and start Claude Code anew. A session moved to the background (from the sessions overview) always runs in full color, whatever the terminal it was started from, so the picker there offers all eight.

### <img src="skill-band/.claude-plugin/icon.png" width="24" align="texttop" alt="">&nbsp;skill-band

A row above the prompt naming the skills loaded into the conversation, so you see at a glance which instructions Claude works with; a skill that runs in an agent of its own shows while it runs. Needs Claude Code 2.1.332 or later.

![skill-band: the skills loaded into the conversation, colored by source, above the prompt (CLI)](images/skill-band.png)<br>
<sub>Terminal</sub>

![skill-band: the skills loaded into the conversation as colored pills above the prompt (app)](images/skill-band-app.png)<br>
<sub>Desktop app and web</sub>

![skill-band: the skills loaded into the conversation as colored pills above the prompt (VS Code)](images/skill-band-vscode.png)<br>
<sub>VS Code extension</sub>

Skills typed as `/name` or loaded by Claude count, not those a subagent loads, since their text stays in the subagent's own context. `/clear` empties the row; a resumed conversation brings its skills back.

A skill that runs in an agent of its own (`context: fork` in its file, or a built-in such as `/code-review`) shows as `⟳ code-review` while it runs, then `✓`, or `✗` when it failed or was stopped, until your next prompt.

The color says where a skill comes from:

| Color  | Source                                   |
| ------ | ---------------------------------------- |
| blue   | personal skill (`~/.claude/skills`)      |
| green  | project skill (`.claude/skills`)         |
| purple | plugin                                   |
| orange | built into Claude Code                   |
| amber  | MCP server                               |
| teal   | claude.ai account                        |
| indigo | managed by the organization              |

The skills of the latest turn stand out. A plugin's prefix is left out (`anthropic-skills:docx` reads `docx`) unless two skills would then read alike. A count such as `docx ×2` means the skill was loaded twice, so its text takes up twice the room in the context.

Hovering a pill in the Desktop app and on the web, or clicking a name in the terminal (without a mouse: `ctrl+x tab`, then Enter), shows the skill's full name, source and description. Note: VS Code shows no tooltip, and built-in skills come without a description.

`/skill-band off` hides the row in every session, `/skill-band on` shows it again, and `/skill-band` alone switches it; `/config` has the same switch.

> [!NOTE]
> **In a Team or Enterprise organization**, you can install skill-band yourself, but it shows less. Claude Code's built-in security plugin keeps some events from the mods you install, and says so once per session (`its skill.prompt hook was skipped`). Then:
>
> - A skill you type as `/name` shows only once its turn is done, not while it runs.
> - A skill you type as `/name` that runs in an agent of its own doesn't show at all.
>
> Skills that Claude loads by itself show as usual. You can't change this in your own settings. An admin can, by turning skill-band on for the organization with `appendPlugins`, see [In an organization](#in-an-organization).

### <img src="usage-band/.claude-plugin/icon.png" width="24" align="texttop" alt="">&nbsp;usage-band

Band above the prompt showing the 5-hour and weekly rate limits of a Claude subscription, with a countdown to each reset and a forecast at the current rate. Shows nothing for API-key accounts, which have no rate-limit windows. Needs Claude Code 2.1.332 or later.

![usage-band: 5-hour and weekly limit bars above the prompt (CLI)](images/usage-band.png)<br>
<sub>Terminal</sub>

![usage-band: 5-hour and weekly limit bars above the prompt (app)](images/usage-band-app.png)<br>
<sub>Desktop app and web</sub>

![usage-band: 5-hour and weekly limit bars above the prompt (VS Code)](images/usage-band-vscode.png)<br>
<sub>VS Code extension</sub>

How to read it:

- **White tick:** how much of the window has already passed. If the bar ends left of it, you are using the limit more slowly than it allows; right of it, faster.
- **Forecast:** the pace so far, carried forward (used ÷ share of the window elapsed), shown as `→ ~75% at reset` or `▲ full in 40m`.

`/usage-band off` hides the bars in every session, `/usage-band on` shows them again, and `/usage-band` alone switches them; `/config` has the same switch.

## Install

There are two ways for yourself, and an organization's admin can [turn mods on for every member](#in-an-organization).

### In the Claude app

No command line needed. The mods are saved to your claude.ai account and load in every Claude Code session signed in to it, on any computer and on the web; sessions signed in with an API key or a token don't get them.

On the **Plugins** page in the Desktop app or on [claude.ai](https://claude.ai) in the browser, add `tiger42/claude-mods` as a marketplace from a repository, then add the mod and start a new Claude Code session. The app lists the marketplace as `claude-mods`; the search on that page finds its mods by name, such as `usage-band`. Updating, turning off and removing work from the mod's page there. [Anthropic's guide](https://claude.com/docs/plugins/overview) has the steps in detail.

### On the command line

The mods are installed on this computer only, for the terminal, the Desktop app and VS Code alike, not for cloud sessions such as those on the web. This takes the Claude Code CLI: [install it](https://code.claude.com/docs/en/setup).

```bash
claude plugin marketplace add tiger42/claude-mods
claude plugin install <mod>@tiger42        # for you, in every project
claude plugin disable <mod>@tiger42        # turn it off again
claude plugin marketplace update tiger42   # to update: fetch the latest versions,
claude plugin update <mod>@tiger42         # then update the mod and start a new session
```

Or have Claude Code update by itself: `/plugin` → **Marketplaces** → `tiger42` → **Enable auto-update**. In a session that is already open, `/reload-plugins` loads a newly installed mod.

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

Members can't turn the mods off then, only hide skill-band and usage-band with their commands. The mods don't run yet in the first session after the settings arrive. `/reload-plugins` or a new session starts them. What the keys do:

- **`autoUpdate`:** lets Claude Code update the marketplace and its mods. It is off by default for any marketplace but Anthropic's own, and without it each computer keeps the version it installed first.
- **`appendPlugins`:** lets skill-band see every skill, as it does outside an organization. The other mods here work without it.

> [!WARNING]
> If you also set `prependPlugins`, list `sec-default@builtin` in it, or the security plugin is off for the whole organization.

To have skill-band and usage-band start hidden, add `isShownByDefault` to the same settings:

```json
{
  "pluginConfigs": {
    "skill-band@tiger42": { "options": { "isShownByDefault": false } },
    "usage-band@tiger42": { "options": { "isShownByDefault": false } }
  }
}
```

A row then starts hidden until the person shows it with `/skill-band on` or `/usage-band on`, which holds on that computer. Don't set `isShown` here instead: a value from the managed settings outranks the person's own, so the row would stay hidden for everyone.

## Development

The checks need Node.js 20.19 or later and `claude` on the `PATH`.

```bash
npm install                  # once, installs the tools
npm test                     # tests of all mods, in <mod>/tests/*.test.ts(x)
npm test -- skill-band       # only the mods named; also for typecheck and validate
npm run lint                 # ESLint and Prettier
npm run format               # fixes what can be fixed automatically
npm run typecheck            # tsc for each mod
npm run validate             # the marketplace and each mod
npm run check                # all of the above
claude --plugin-dir ./<mod>  # load a working copy, hot-reloads on save
```

`npm run lint` and `npm run typecheck` need the type declarations that an interactive `claude --plugin-dir ./<mod>` writes into the mod; when they're missing, the scripts say what to run.

To add a mod, create its folder, list it under `plugins` in `.claude-plugin/marketplace.json`, and add a row to the overview and a section above. The npm scripts take the mods from that list.

Raise the `version` in a mod's `.claude-plugin/plugin.json` with every change to the mod: installs from GitHub update only on a new version.

### Use a local clone as the marketplace

```bash
git clone https://github.com/tiger42/claude-mods.git ~/claude-mods
claude plugin marketplace remove tiger42   # only if added from GitHub; uninstalls its mods
claude plugin marketplace add ~/claude-mods
```

A marketplace added from a local folder loads each mod in place, so an edit or a `git pull` takes effect at the next session or `/reload-plugins`, with no update step. On Windows, run this in PowerShell with `$HOME\claude-mods` in place of `~/claude-mods`, and keep the clone on a local disk: Claude Code refuses a marketplace on a network drive.

## License

[MIT](LICENSE)
