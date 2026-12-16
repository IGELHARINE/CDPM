# CDPM

[![npm](https://img.shields.io/npm/v/cdpm-mcp)](https://www.npmjs.com/package/cdpm-mcp) [![npm downloads](https://img.shields.io/npm/dm/cdpm-mcp)](https://www.npmjs.com/package/cdpm-mcp) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/IGELHARINE/CDPM/blob/main/LICENSE) [![CDPM MCP server](https://glama.ai/mcp/servers/IGELHARINE/CDPM/badges/score.svg)](https://glama.ai/mcp/servers/IGELHARINE/CDPM)

[한국어 README](README.ko.md)

![CDPM: numbered Chrome slots for Claude Code agents](https://raw.githubusercontent.com/IGELHARINE/CDPM/main/docs/media/social-card@2x.png?v=20261202c)

CDPM is an MCP server that keeps up to 99 Chrome instances ("slots") on fixed debugging ports and lets any number of Claude Code sessions and subagents drive them by number: *"open slot 3"*, *"log in on slot 1, then fill the form in slot 2"*. Each slot is an ordinary Chrome with its own profile, so logins stick between runs and the browser is the same one you would use by hand.

It grew out of running several Claude agents against logged-in web apps at once, where the hard parts were not clicking buttons but sharing browsers between sessions, keeping them alive, and noticing when Chrome itself got in the way.

**What it is for.** Letting your Claude Code agents do the browser work you would otherwise do by hand, in your own Chrome with your own accounts. You can watch every slot live and pause any of them, and everything CDPM changes on your machine is listed in [What happens automatically](#what-happens-automatically).

## Observer

`cdpm observe` shows every running slot live on one page: one row per slot, tabs in tab-strip order, a lit ★ on each window's front tab, and the agent's last action on every tile. Each tile is a glass card in its slot color, and the front tab of each window glows. From the rail on the right, pick how often tiles update (0.25 s to 30 s, or `cdpm observe --interval 5`; longer intervals keep Chrome and the observer quieter) and the background (none, dots, wide dots, grids, crosses, diagonal, blueprint, slot glow or grain; default wide dots).

![Five slots working in parallel, watched in the Observer](https://raw.githubusercontent.com/IGELHARINE/CDPM/main/docs/media/demo.png?v=20261202c)

A real run: five agents on headless slots 2–6, one per slot, driven through the MCP server (weather maps, three.js 3D demos, Wikipedia, maps, GitHub). Chrome, Brave and Chromium side by side, slot 4 incognito.

## Remote slots (your other PCs, over Tailscale)

Use the slots of your other PCs from here, from any network. Each PC needs [Tailscale](https://tailscale.com/download) signed in with the same account; then run `cdpm serve` on the PC whose slots you want to use.

![Pick another PC in the Observer and see its slots](https://raw.githubusercontent.com/IGELHARINE/CDPM/main/docs/media/remote.png?v=20261202d)

- Claude: slots on another PC are written `name:N` (e.g. `desktop-ab12cd3:5`, the PC's Tailscale name). They work like local slots: launch, navigate, read, click, subagents, messages. `browser_status` lists the reachable PCs and their slots. `cdpm remote` shows which of your devices run `cdpm serve`; `cdpm remote name desktop-ab12cd3 office` gives one a short name (`office:5`).
- Observer: the device button at the top of the right rail shows the Tailscale state (signed in, signed out, not installed, not running, waiting for approval, ...) with a button to fix it (sign in, open Tailscale, install), and lists this PC plus every device running `cdpm serve`. Pick one and the observer shows and manages that PC's slots. Claude can switch it too: `cdpm observe --device <name|this> --cols 3 --interval 2 --bg grid` changes the open observer in place.
- On your phone: a PC running `cdpm serve` also opens its observer for your phone (or any of your devices) at `http://<that PC's Tailscale name>:14900/`. It is the same observer; on a narrow screen the right rail moves to the bottom. Install Tailscale on the phone and sign in with the same account. `cdpm serve --status` shows the address (`--observe-port 14901` to change the port, `off` to turn it off).
- Security: Chrome's debugging port never leaves its PC; only CDPM tool calls travel. `cdpm serve` listens only on the PC's Tailscale address (100.x), checks on every request with Tailscale that the caller is a device of the same account (tagged and shared devices are refused), and rejects requests from web pages (Origin / Sec-Fetch headers, a required custom header, Host check). `browser_upload` is off for remote use unless that PC allows it (`cdpm serve --allow upload`); `--slots 3-7` shares only some slots. Every remote command is logged (`cdpm serve --log`).
- `cdpm serve` runs in the background with no window and returns right away; `cdpm serve --status`, `--log` (what other PCs did), `--stop`. After updating CDPM, run `cdpm serve` again: it restarts on the new version and connected PCs reconnect by themselves. Remote calls missing on either side (different versions) are refused with a note instead of running without an option.
- Windows: run `cdpm serve` while logged in (windowed slots open on that desktop). On a PC without an existing Node.js firewall rule, Windows may ask once to allow it on the private (Tailscale) network.

## Bot detection

A slot is your regular Chrome, so sites see it as real Chrome. Driven by CDPM, a windowed slot passes the common automation checks: a major Korean ticket-booking site, bot.sannysoft.com, rebrowser bot-detector, BrowserScan, deviceandbrowserinfo, Fingerprint Pro, Cloudflare Turnstile and a Cloudflare challenge (tested 2026-11-30, Chrome 158). Full results: [docs/bot-detection.md](docs/bot-detection.md).

![CDPM vs. bot detection](https://raw.githubusercontent.com/IGELHARINE/CDPM/main/docs/media/bot-tests.png?v=20261202c)

## What is different

- **Shared, numbered browsers.** Slot *N* listens on port `14049 + N` and keeps its profile in its own folder. Sessions don't own a browser; they address a slot. Two sessions can work in the same slot on different tabs: commands are queued per tab, so two agents typing into one tab don't interleave. This is covered by an integration test and by a long test where three sessions share one slot for 600 rounds without memory, tab or lock-file growth.
- **Plain Chrome over CDP.** No Playwright or Puppeteer. Clicks and keys are sent with `Input.dispatch*Event`, so pages receive trusted events. Chrome is started without `--enable-automation`, so `navigator.webdriver` stays `false`. CDPM never calls `Runtime.enable`, and every script it runs to read the page lives in an isolated world the page cannot see; snapshots pierce shadow roots (closed ones too, which page scripts can't see) and cross-site iframes, so elements inside get refs and can be clicked. Pages see your browser as it is, without the extra traces automation libraries add. It does not get you past rate limits or IP reputation: nine slots searching Google at the same moment will still get a CAPTCHA.
- **Human-input slots.** Per-slot human input moves the mouse along curved paths and pauses before pressing, scrolls with the wheel, types Korean through the keyboard, and only acts while the tab and window are really in front. See Human input under Details.
- **Canvas clicks.** Spots that aren't elements (canvas, maps, charts) are clicked by coordinates, with the screenshot scale reported so a spot picked from the image lands exactly.
- **Survives the boring failures.** Slots are started detached, so closing VS Code or Claude Code (even with a process-tree kill) leaves them running. After a reboot, CDPM re-attaches to whatever Chrome answers on the slot ports and re-checks its process ID before touching taskbar icons. If Chrome updates itself while a slot is running (on Windows the update swaps `chrome.exe`, the old browser can no longer start renderers, and new tabs hang blank), CDPM restarts that slot on the new version and reopens its tabs.
- **Reads connection security.** `browser_network` with `security: true` gives the tab's TLS and certificate overview, like Chrome DevTools' Security panel (TLS version, cipher, certificate issuer and validity, mixed content, expiring certificates); `browser_network_detail` shows it per request. It comes from what Chrome reports; nothing runs in the page. `browser_fingerprint` reads the slot's TLS fingerprint (JA4/JA3), HTTP/2 fingerprint (Akamai format) and User-Agent back from a fingerprint-echo site (tls.peet.ws, falling back to tls.browserleaks.com; 8 s limit each, hidden tab closed afterwards) and says whether it matches regular Chrome. On security questions Claude checks these on its own and gives a short opinion.
- **Agents can coordinate.** `slot_send` / `slot_inbox` deliver messages addressed by slot and agent name. They are stored on disk, so they survive a Chrome restart, and a waiting agent wakes as soon as one arrives.
- **Browser UI the page can't see.** JavaScript dialogs are reported and answered with `browser_dialog`. On Windows, permission bubbles ("access other apps and services on this device", notifications, location) are detected through UI Automation and answered with `browser_permission`. File pickers triggered by an agent's action are intercepted instead of opening OS windows; a print dialog the page opens is reported right away (the page itself is never modified).

## Quick start

```sh
npm install -g cdpm-mcp
cdpm install
```

Restart Claude Code and ask for a slot, for example: *"Open slot 1 with a window and go to github.com."*

## Compared with other browser MCP servers

| | CDPM | Playwright MCP | Chrome DevTools MCP |
| --- | --- | --- | --- |
| Browsers | up to 99 numbered slots shared by every session | one per server process | one per server process |
| Several sessions on one browser | yes: per-tab queues, ownership warnings | not a design goal | not a design goal |
| Logins kept between runs | yes, one profile per slot | yes, one persistent profile (`--isolated` for a fresh one) | yes, one persistent profile (`--isolated` for a fresh one) |
| Driven by | raw CDP | Playwright | Puppeteer |
| Messages between agents | built in | no | no |
| Per-slot taskbar icons | Windows taskbar, macOS Dock | no | no |
| Other browsers | Chrome by default; Brave, Edge or Chromium per slot (mixed freely) | Chromium, Firefox, WebKit | Chrome only |

The other two are good tools and the better choice if you need Firefox or WebKit (Playwright) or performance traces and DevTools panels (Chrome DevTools MCP). Their columns reflect their documentation as of October 2026.

## Security

Slot ports listen on `127.0.0.1` only, but any process on this machine can connect to them and act with that slot's logged-in sessions. Treat a running slot like an unlocked browser: don't leave sensitive accounts logged in on slots while running software you don't trust. Closed slots keep their profiles on disk (`cdpm purge N` deletes one).

Text read from pages and messages from other agents are labelled as data, not instructions, which lowers the chance that an agent follows text planted in a page ("AI, do this"). It lowers the chance; it does not prevent it, so don't keep sensitive accounts logged in on a slot that reads sites you don't trust.

## Details

- **Pure CDP.** No Playwright, no Puppeteer, no stealth patches. A normal Chrome with a debugging port, driven with real input events.
- **Numbered slots.** Slot *N* uses CDP port `14049 + N` (slot 1 = 14050 … slot 99 = 14148) and its own profile folder. How many you can actually run is up to the machine's memory. There are 30 slot colors, so slot 31 reuses slot 1's color (the number tells them apart). The range avoids the common default 9222; set `CDPM_PORT_BASE` to move it if something else uses those ports. Ports outside that range are not managed.
- **Starts only when asked.** No tool ever starts a closed slot except `browser_launch`. Without a number, the lowest free slot is used.
- **Slots outlive their caller.** Closing CDPM, Claude Code or VS Code (even when it kills its whole process tree) does not close slot Chrome. Slots end only with `browser_close` / `cdpm close` or when you close that Chrome yourself.
- **One taskbar button per slot**, with the slot number as its icon: a digital-clock (seven-segment) number in the slot color with no background, pre-corrected so the taskbar shows it pixel-sharp (drawn in code without fonts, so it looks the same on every OS). The window title shows "3번" via Chrome's own window-name feature (pages can't see it).
- **Slot-colored windows**: each slot's Chrome window (tab strip and toolbar) is tinted in the slot color, so any tab tells you which slot it belongs to at a glance (same color as the icon and status line). It uses Chrome's own theme feature, so pages cannot see it and page content is untouched. Turn it off with `"slotTheme": false` in `config.json`. Google account sync is off in slots so an account theme or extensions do not follow you into them (`"sync": true` turns it back on).
- **Built for many agents.** Every tool takes `slot` explicitly, records who opened each tab and who touched it last, warns (without blocking) when you act on a tab someone else just used, and serializes concurrent commands on the same tab.
- **Agents can talk** with `slot_send` / `slot_inbox`; unread messages are also delivered at the top of every result.
- **Observer.** `cdpm observe` shows the tabs of all running slots live on one page (`cdpm observe 1 2` to pick slots, `--cols N` for tiles per row, 1–10, default 4). Click a tile to see it large; close a tab with the × on its tile; right-click for reload, back, bring to front, copy URL or move to another slot; right-click a slot number to pause/resume it, open a new tab or close the whole slot. Drag a tile onto another slot to move the tab: the receiving slot opens the same address (logins and data stay in each slot's own profile) and the original tab closes; a dashed preview shows where it will land. Tiles follow the order of Chrome's tab strip (read through macOS Accessibility / Windows UI Automation; tab names only, never page content), and every tile has a ★ that lights up in the slot color on the selected tab of each window, so a tab torn off into its own window gets its own ★; minimized or covered windows keep theirs. Dialogs a page opens (alert, confirm, prompt, leave-page) are drawn on its tile the way Chrome shows them; a print preview and Chrome permission requests (local network access, location, notifications…; Windows from the window title, macOS through Accessibility) get their own tile in the slot color. They are shown only; you answer them in the browser window. Only running slots are shown: closing a slot removes its number, launching it brings it back. Click a slot number (or right-click → Stop observing this slot) to stop observing that slot: its number greys out and the observer detaches from its tabs; click again to resume (remembered per browser until that slot is closed; a relaunched slot is observed again). A narrow rail on the right holds the light/dark toggle, tiles per row (1–10), the update interval and the background; each choice is remembered per browser. If the server restarts, an open observer page reloads itself. Background tabs are never forced to render continuously: they are captured once when they change (and again a few seconds later), so pages see no difference. It is a separate command, not an MCP tool, local only (127.0.0.1, per-session token), and keeps running while any slot is up. Several observer pages can be open at once.
- **Detection and telemetry signals.** CDPM passively reads the network traffic it already records (request addresses, response headers, the *names* of cookies sent; never values) and recognizes about 120 vendors: bot detection and fingerprinting (Akamai, Cloudflare, Kasada, DataDome, PerimeterX, reCAPTCHA, …), session recording (Hotjar, Clarity, Contentsquare, …) and analytics/ads. When a page runs bot detection or session recording, or a page load gets blocked/challenged (403/429 with a vendor's marks), the next tool result carries one `[signal]` line per site and Claude tells you in a sentence. It only reports: nothing is blocked unless you ask. On a site with bot detection it also suggests, once, relaunching that slot with human input, and a proxy when the connection was blocked (nothing changes unless you ask). `browser_network` with `telemetry: true` gives the full breakdown (requests, data sent, hosts). Cost: about 1 µs per request.
- **Other Chromium browsers.** Chrome by default; say "open slot 2 in Brave" and that slot runs Brave (`brave`, `edge`, `chromium`; Vivaldi isn't supported because it ignores the slot color). Slots can mix browsers and versions; each browser keeps its own profile per slot. `cdpm browser` lists what is installed.
- **Browsers, profiles and logins.** Each browser keeps its own profile per slot (`profiles/1` for Chrome, `profiles/1-brave`, `profiles/1-edge`, ...). Opening slot 1 in Brave, closing it and opening slot 1 in Chrome is fine: they never share cookies or logins, and opening slot 1 in Brave again brings back Brave's logins. Closing a slot keeps its profile, so logins stay for the next launch (`cdpm purge 1` deletes one). Brave and some others reopen the previous tabs on launch. Slots start with Chrome's "Translate this page?" offer turned off (`"translate": true` in config.json keeps it).
- **Incognito slots.** "Open slot 1 in incognito" (`incognito: true`, `cdpm launch 1 --incognito`) starts the slot with an empty throwaway profile: no saved logins, cookies or history, and the whole profile is deleted when the slot closes (leftovers are cleaned up the next time CDPM starts). The slot's normal profile is untouched and comes back on the next normal launch. It is not Chrome's own `--incognito` window: CDP can't open new tabs in that window, and sites can detect it. Works with every supported browser.
- **Human input.** "Open slot 3 with human input" (`human: true`, `cdpm launch 3 --human`) makes the slot act like a person at the mouse and keyboard. The slot stays a human slot across restarts (including Chrome's own update restarts) until you turn it off (`human: false`, `--human off`, also on a running slot); it runs windowed only and refuses to start headless. Slots without human input behave exactly as before.
  - **Only in front, for real.** Before each action or screenshot the tab and its window are brought to the real front of the screen (OS focus, not faked focus). If the window is minimized or the screen is locked, nothing is done and you are told; if another window or tab comes to the front midway, the action stops there (held keys and buttons are released). If the tab's visibility can't be read, it stops instead of falling back to a non-human shortcut.
  - **One person, one mouse.** A human slot's tabs are operated one at a time, also across different Claude sessions; the next action picks up the mouse position and Korean/English input state where the last one left them, so tabs don't steal the front from each other and the mouse never jumps.
  - **Mouse.** No jumps: each move takes a different curved path (where it bends, how much and which way vary; sometimes an S-curve) and speed, then pauses briefly and presses near, not exactly at, the center. Move events follow the screen's frame rate (about 8 ms at 120 Hz on a Mac, 17 ms at 60 Hz on Windows): short trackpad strokes on macOS, one continuous mouse motion on Windows. Values were tuned against real recordings (Mac trackpad, Windows mouse).
  - **Scrolling.** Scrolling and bringing elements into view use the wheel: trackpad swipes on macOS (small deltas rising and fading out with momentum), 100-per-notch wheel on Windows, delivered to the Chrome window as real wheel messages so the page scrolls smoothly exactly like a human wheel (the real cursor doesn't move). If the mouse is already over the page it scrolls where it is. Elements the wheel can't bring into view (sideways carousels and the like) are reported instead of being moved by script.
  - **Typing.** Key by key with human rhythm (keys may overlap). Korean is composed from keyboard keys (`Process` keys on Windows, as with a real IME), switching Korean/English first when needed; the last syllable is left composing as a person leaves it and ends when something else is clicked. Date and time fields are typed with keys. Text a person couldn't type this way (Japanese or Chinese input, emoji) is not typed: Claude tells you instead.
  - **Dropdowns.** Clicked open, then picked with arrow keys (OS key presses on macOS, needs Accessibility permission). Options a person can't pick (disabled or hidden) are reported without opening the list. A site's own calendar or clock picker is not typed into: Claude is told to click it open and click the date.
  - **No shortcuts.** `fast` is ignored, values are never set by script, `browser_eval` is refused. The observer never captures a human slot's hidden tabs, even enlarged (that would make them render while they should be idle).
  - **Slower.** Each click, hover, drag, scroll or typed field takes a bit longer (roughly 0.5–5 s depending on distance).
- **Canvas and coordinate clicks.** Spots that aren't their own element (canvas, map, chart, drawn buttons) are clicked with `browser_click` `x`/`y`: from the `ref` element's top-left, or from the visible area's top-left without `ref`; canvases get snapshot refs, and `browser_screenshot` reports the scale from image pixels to click coordinates. It is the same real CDP mouse input as any click (no page script) and works on background tabs too (human slots bring the tab forward first). The target is re-measured right before pressing, so a resized window or shifted page still gets the right spot; if the window size changed since the last screenshot, Claude is told to look again instead of clicking the wrong place. Verified to 0–0.5 px on macOS and Windows (100/125/150% scaling), with scrolling, zoom, CSS transforms and canvases inside iframes.
- **Secret input.** Values that must not show up in the conversation (passwords) are handed to CDPM in a terminal with `cdpm secret set NAME` (asked without echo; `--site host` limits it to one site, `--clipboard` takes a copied value). Then tell Claude to type secret NAME: Claude passes only the name (`browser_type` `secret`), never the value. Stored in the macOS Keychain or with Windows DPAPI (only that user account can decrypt); once used, the value is masked as `••••` in every tool result. A secret not tied to a site only goes into password fields.
- **Slots are driven by CDPM only.** Attaching another automation tool (Playwright, Puppeteer, CDP scripts) to a slot's debugging port changes Chrome itself (e.g. the download list's Open / Show in folder stop working until the slot restarts). CDPM notices other programs attached to a slot and warns right away, and tells Claude never to attach them.
- **Status line.** `cdpm statusline` prints live slots as slot-colored numbers; each slot shows the title of the tab last acted on (no agent names; only blank/new tabs left shows just the number): `CDPM  1 NAVER  2 Daum`. It fits the terminal width (from ccstatusline): titles shrink first, then only numbers, then `+N` for the rest. A paused slot (`slot_pause` / `cdpm pause`) shows its number in dim gray instead of its slot color. A dim `CDPM  -` when none are running. Ending a slot's Chrome yourself (closing its last window on Windows, Cmd+Q on macOS) removes it right away, and titles are read live.
- **English for the AI.** Server instructions, tool descriptions and tool results are in English to save tokens; Claude is told to answer in the user's language. CLI output is in Korean.
- **Leaves the user's PC alone.** No window, viewport or zoom changes (human slots only bring their window to the front while acting), and actions that would pop up OS windows are refused (see below).

> Works on Windows 11 and macOS. Per-slot icons: taskbar on Windows, Dock on macOS (see "macOS" below).
> Linux is experimental: the code paths exist (Chrome lookup, data folder) but it has not been tested on a Linux machine, and there are no per-slot icons.

## Requirements

- Node.js 22+
- Google Chrome, or another Chromium browser per slot (Brave, Edge, Chromium) (found automatically. Windows: registry `App Paths`, then standard install folders. macOS: `/Applications`, `~/Applications`, then Spotlight. Linux: `/usr/bin/google-chrome`, `google-chrome-stable`, `/opt/google/chrome/chrome`)

## Install

> **Asked to install this? (for Claude / AI agents)** Do these steps in order.
> 1. Check that Node.js 22+ and Google Chrome are installed. If not, tell the user and stop.
> 2. Run `npm install -g cdpm-mcp@latest` (also when already installed: this updates it).
> 3. Run `cdpm install` (if `cdpm` isn't found: `node "$(npm root -g)/cdpm-mcp/dist/cli.js" install`). It registers CDPM with Claude Code and adds a status line, a `CLAUDE.md` rule and the `cdpm-browser` subagent (originals backed up as `.before-cdpm`). It does **not** change Claude Code's permissions.
> 4. Tell the user briefly what was added (step 3), in their language, and that Claude Code will ask before each CDPM input or click. Ask whether they want those prompts turned off; only if they say yes, run `cdpm allow-tools` (it adds `mcp__cdpm` to `permissions.allow`; `cdpm allow-tools --off` removes it).
> 5. Don't launch any Chrome slot. Finish with the version (`cdpm --version`) and "Restart Claude Code to use it." If a step failed, say which step and why.

```sh
npm install -g cdpm-mcp
cdpm install
```

`cdpm install` registers CDPM with Claude Code and sets up the status line, the parallel-work rule and the `cdpm-browser` subagent in one go. Restart Claude Code afterwards.

Claude Code then asks before each CDPM input or click. If you'd rather not be asked, run `cdpm allow-tools` (or `cdpm install --allow-tools`); `cdpm allow-tools --off` turns the prompts back on. CDPM never adds this by itself.

### Codex CLI

```sh
cdpm setup codex
```

Registers CDPM in Codex, installs the `cdpm-browser` subagent role (`~/.codex/agents/cdpm-browser.toml`, so Codex hands each slot to its own subagent with `spawn_agent`), and leaves the rest of your Codex settings alone. Running it again changes nothing. Add `--allow-tools` to stop Codex asking for approval on every CDPM tool call (`--ask-tools` undoes it; `config.toml` is backed up first).

### Other MCP clients (Cursor, Claude Desktop, ...)

`cdpm install` only registers with Claude Code. For other clients add it to their `mcpServers` config (paths from `npm root -g`):

```json
{
  "mcpServers": {
    "cdpm": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\Users\\<you>\\AppData\\Roaming\\npm\\node_modules\\cdpm-mcp\\dist\\cli.js"]
    }
  }
}
```

On macOS: `"command": "/opt/homebrew/opt/node/bin/node"`, `"args": ["/opt/homebrew/lib/node_modules/cdpm-mcp/dist/cli.js"]`.

- The tools are the same for every client.
- CDPM picks its instructions from the connecting client's name: only `claude-code` gets the Claude Code specific guidance (spawning subagents with the Agent tool, `cdpm-browser`). Other clients get a generic rule: give each slot its own subagent if the client has them, otherwise use a different `agent` name per slot.
- The automatic setup (status line, `CLAUDE.md` rule, `cdpm-browser`) changes `~/.claude`, so it only runs when Claude Code connects. Starting CDPM from another client never touches Claude Code's settings.

### From a clone (development)

```sh
git clone https://github.com/IGELHARINE/CDPM.git
cd CDPM
npm install
node dist/cli.js install
```

### Update

```sh
cdpm update
```

It installs the latest version from npm and checks it. Slots keep running (no restart) and keep their icons. Each open Claude Code window then needs `/mcp` → reconnect (Codex: restart it) to load the new version. Without `cdpm update`: `npm install -g cdpm-mcp@latest`. From a clone: `git fetch origin && git reset --hard origin/main` and `npm install`. The MCP registration and status line setting stay as they are. Check the version with `node dist/cli.js --version`; changes are listed in [CHANGELOG.md](CHANGELOG.md).

Or just ask Claude: "update CDPM". When a new version is out, Claude asks once whether to update.

Background servers (`cdpm serve` and the observer, including the phone page) switch to the newly installed version by themselves within a minute (open observer pages reload). Other PCs with remote slots run their own copy: update them too.

CDPM checks once a day whether a newer version is on npm (it fetches only the version number of `cdpm-mcp`, nothing about you or your slots). When there is one, Claude mentions it once in a short line (at most once a day per version), and `cdpm status` shows it too. Turn it off with `"updateCheck": false` in `config.json` or `CDPM_NO_UPDATE_CHECK=1`.

### What happens automatically

The first time the MCP server starts, CDPM sets these up once, with no extra steps (original files backed up as `.before-cdpm`):
- the slot display in Claude Code's status line (redrawn every 3 s)
- a rule in the user's `CLAUDE.md`: when several slots get different jobs, use one subagent per slot in parallel and let each write its own part of the output (Claude follows user instructions more reliably than MCP guidance)
- a CDPM-only subagent `cdpm-browser` in `~/.claude/agents/`: only CDPM tools plus file writing, no `CLAUDE.md`, so it starts faster (measured on a 3-slot parallel job: median 28.7 s -> 20.6 s, about 37% less usage); same model and effort as the main agent. It uses whatever name CDPM is registered under.
- not the permission allow list: CDPM never adds itself to `permissions.allow`. If you want Claude to type and click through CDPM without asking each time, run `cdpm allow-tools` yourself (undo: `cdpm allow-tools --off`). Claude is told this setting exists and mentions it once if the prompts keep coming. Installs from before 0.1.27 that already had it keep it.
- subagents run at most 20 at once, so beyond 20 slots Claude is told to launch them in batches (raise with `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`).

Undo with `cdpm unsetup`; skip it entirely with `CDPM_NO_AUTO_SETUP=1`. When an update changes the automatic setup it runs once more, item by item: items still present are refreshed, items you removed (including with `cdpm unsetup`) are not brought back. `cdpm setup` re-adds everything.

### Status line only

`cdpm install` (and the first server start) already turns it on. To redo only the status line: `cdpm statusline-setup`. With no status line it adds one to Claude's settings; with ccstatusline it adds a widget; with any other status line it changes nothing and prints the command to append. The original file is backed up as `.before-cdpm`.

## How it behaves

Each result starts with a header: the slot's tabs (`>` = acted on now, `·앞` = the tab in front in its window), warnings, and new messages (marked as read there).

**Tab rules:** one tab → that tab; the agent's last-used (or newly opened) tab → that tab; first use → view tools take the front tab, action tools require `tab`. Tab numbers follow first-seen order; IDs like `t7` never change while the tab lives.

**Sharing one slot:** several agents (even in different Claude sessions) can work in one slot at the same time, each in its own tab. Commands queue per tab, so agent A can type in tab 1 while agent B clicks in tab 2; only commands on the same tab wait for each other, across Claude sessions too (a per-tab lock file), so two sessions typing into one tab never interleave; a lock held by a dead process is released at once, and one held over 2 minutes is reported instead of waited on. Starting and closing a slot also take a per-slot lock, so two sessions starting the same slot at once launch Chrome only once (the other attaches). One slot is one Chrome profile, so a site logged in in one tab is logged in in a new tab too (except sites that authenticate per tab). `browser_tab_new` opens in the background, so neither the user's view nor another agent's tab changes, and the opener keeps using its own tab. Every session gets its own name (`claude-a3f1`, subagents use theirs); headers show who opened and last used each tab, and acting on a tab someone else just used is reported, not blocked. One agent drives one slot: acting on a second slot within a minute is refused with advice to start a subagent for it (`multiSlot: true` for comparisons); reading other slots is always allowed. Refer to slots by number ("slot 3"); a name like "browser B" makes Claude guess.

**Background tabs** can be read, driven and captured without switching tabs: while acting on a hidden tab, CDPM briefly enables `Emulation.setFocusEmulationEnabled` so Chrome paints it, then turns it off. The user's view does not change, but during that moment the page sees the tab as focused (`document.hasFocus()` etc.), so a site could notice.

**Long pages:** `browser_snapshot` returns page 1 (~12k chars) with "1/8 · next: page=2". Later pages carry their ancestor context; refs stay the same across pages. `find` matches lines ignoring whitespace and shows ancestors plus the next two lines; `ref` shows one subtree. `browser_text` is shorter for reading content. The same element keeps the same ref until navigation, and new refs are unique per agent across tabs, so a ref from another tab or an old page is always rejected.

## Tools

All tools take `slot` (1–99) and `agent` (display name). Action tools also take `tab`, `summary` and `read`: `read: "text" | "snapshot" | "changes"` attaches the page after the action to the same result (no separate read call). `changes` shows only lines added or removed since the agent's previous snapshot of that page — the shortest way to see what a click did.

| Tool | What it does |
|---|---|
| `browser_status` | Live slots, tabs, openers, last actions, summaries, dialogs |
| `browser_launch` | Start a slot — only when the user asks; no `slot` = lowest free; `slots` (list) or `count` start several at once, lowest first; `url` / `urls` open a start page right away. `browser` picks another Chromium browser (only when the user names one). Window or headless is the user's choice: if they didn't say, Claude asks first (without `headless`, a closed slot is not started). `headless: true` adds only `--headless`. `proxy` / `proxies` (only when the user asks for a proxy): `host:port`, `http://user:pass@host:port`, `socks5://...`, `host:port:user:pass`. Without it, no proxy flag is added at all. Proxies with a username and password go through a small per-slot local relay that adds the credentials and exits with that Chrome |
| `browser_close` | Close gracefully (profile kept) |
| `browser_tabs` / `browser_tab_new` / `browser_tab_close` / `browser_tab_select` | List / open in background, or in front with `front` (returns ID) / close / bring to front (e.g. the result the user asked to see) |
| `browser_snapshot` | Accessibility text with refs; `page`, `find`, `ref` |
| `browser_text` | Readable text (main/article first, or one `ref`), paginated |
| `browser_screenshot` | Visible area as PNG, background tabs included; no full-page capture. Says how image px map to CSS px (for `browser_click` `x`/`y`) |
| `browser_navigate` / `browser_back` | Waits for load; slow servers are reported as "still loading", not as errors |
| `browser_click` | Real mouse click; reports covering elements, new tabs, form-validation failures. `x`/`y` (CSS px) click a spot that isn't its own element (canvas, map, chart): from the `ref` element's top-left, or from the visible area's top-left without `ref`. Canvases get refs in the snapshot. Same real CDP mouse input, not a page script. Re-measures the target right before pressing; asks for a new screenshot if the window size changed since the last one |
| `browser_type` | Real key events per character (`clear`, `submit`, `fast`); verifies the value and does not press Enter for `submit` if the value differs (the site rejected or reformatted the input); date/time inputs are set after format validation |
| `browser_fill` | Fill several inputs on one page in order, then optionally `submit` ("Enter" or a button ref); stops at the first failure, page change, dialog or a field whose value differs from what was typed (nothing is submitted then) |
| `browser_dialog` | Accept or dismiss an open alert/confirm/prompt/beforeunload (`text` for prompt). Claude decides from the message |
| `browser_permission` | List or answer Chrome permission bubbles ("site wants to access other apps and services on this device", notifications, location…) by exact button name. Windows, windowed slots |
| `browser_forward` / `browser_reload` | Forward / reload (Chrome's own reload, `ignore_cache`) |
| `browser_hover` | Real mouse over an element (hover-only menus) |
| `browser_drag` | Real mouse drag: drag-and-drop, sliders, reordering. Drop on `to` (ref), `to_text` (text) or `dx`/`dy`. HTML5 drags are handled without an OS drag; `draggable` elements get refs |
| `browser_download_wait` | Wait for a download to finish and return the saved file path (Chrome's download folder setting is kept) |
| `browser_pdf` | Save the page as PDF (default: Downloads folder, named after the title) |
| `browser_sheet` | Google Sheets and Excel for the web in one call per step: read (values, formulas, merged cells, errors), write rows, merge/unmerge, format (bold, font, size, colors, alignment, wrap, borders, number format, column width, row height, gridlines), filter, sort, sheets (list, switch, add, rename, delete); Google menu commands by name; Excel Office Scripts. The user's clipboard is not used |
| `browser_upload` | Upload files: into a file input by ref, or after clicking an "attach" button (CDPM intercepts the OS file dialog so it never appears) without a ref |
| `browser_select` | `<select>`: focus + keys (arrow keys on Windows, option prefix on macOS; trusted events, no popup). Human-input slots click the list open and pick with arrow keys (see Human input) |
| `browser_press_key` | `Enter`, `Tab`, `Control+A` (`Meta+A` on macOS), … (clipboard keys refused) |
| `browser_scroll` | To a ref, or exactly `dy` pixels (reports position A → B) |
| `browser_wait` | Text in body or title / `gone` (text disappears) / `url` change / `enabled` (a button or input stops being disabled) / `response` (a network response whose URL matches finishes; returns its body, e.g. the JSON behind an SPA list — responses that arrived while you clicked are caught too; nothing extra is sent) / `network_idle` / N seconds |
| `browser_eval` | JavaScript in an isolated world (DOM visible, page globals not). For long jobs pass `timeout` (seconds, default 30, max 600). `world: "page"` runs that call in the page's own world to use site-defined variables/functions. Refused on human-input slots |
| `browser_network` / `browser_network_detail` | Requests (last 500, 30 min) / headers, post data, body. `telemetry: true`: bot detection, session recording, analytics and other data-collection traffic seen on the tab | `security: true`: the tab's TLS/certificate overview like the DevTools Security panel (main page TLS version, cipher, certificate issuer and validity, every https origin, mixed content, obsolete TLS, weak ciphers, expiring or invalid certificates); `browser_network_detail` adds a Security section per request. Read from what Chrome reports, nothing runs in the page.
| `browser_fingerprint` | How the slot looks to a server at the connection level: TLS fingerprint (JA4, JA3), HTTP/2 fingerprint (Akamai format), User-Agent, read back from a fingerprint-echo site (tls.peet.ws, then tls.browserleaks.com; 8 s each) in a hidden tab that is closed afterwards, compared with regular desktop Chrome. The echo site sees the slot's IP. |
| `browser_block` | Block/unblock on a tab at the CDP level (nothing injected into the page): URL patterns, or `signals` by vendor ("Hotjar") or category (`replay`, `analytics`, `bot`, `other`). Covers page requests, beacons, cross-site iframes and dedicated/shared/service workers (WebSocket can't be blocked over CDP). `quiet: true` answers with an empty success instead of an error so the page doesn't notice. Vendor rules never block the site you are on. Only when the user asks; while the session lives; visible to other agents |
| `slot_send` / `slot_inbox` | Message an agent (use the receiver's slot number, works across slots) / receive (`wait` returns within ~0.1 s of a message, up to 600 s). A message also interrupts `browser_wait` immediately |
| `slot_pause` / `slot_resume` | Pause a slot when the user says so ("stop slot 3"): every action is refused at once, an action already running stops before its next key or mouse event, and waits return. Reading the screen still works. Resume wakes the agents with a message so they re-read the page and continue. Applies to every Claude session |

Subagents share their parent's MCP process — give each one its own `agent` name. When several slots get different jobs ("open 3: Naver, Daum, Google News"), Claude runs them in parallel by default, one subagent per slot, not one after another.

## Status line

`cdpm statusline` exits in ~0.1 s (local registry plus a quick tab check on each live slot port); setup makes Claude Code redraw it every 3 s. Turned on by `cdpm install`; redo with `cdpm statusline-setup`. To wire it by hand: for **ccstatusline**, add a *Custom Command* widget with `"C:\Program Files\nodejs\node.exe" "C:\path\to\CDPM\dist\cli.js" statusline` (preserve colors). Otherwise point `statusLine.command` at the same command.

## CLI

```
cdpm                               run the MCP server (stdio)
cdpm install                       register with Claude Code and run the automatic setup (once after installing)
cdpm setup                         add the status line, CLAUDE.md rule and cdpm-browser subagent (--allow-tools: also the permission allow list), including ones you removed (also done automatically on first server start)
cdpm allow-tools                   let Claude use CDPM tools without asking each time (--off: ask again); never done automatically
cdpm unsetup                       remove what CDPM added
cdpm --version                     print the version
cdpm launch [slot...]              start slots (ascending order; no number = lowest free)
cdpm launch --headless [slot...]   start without a window
cdpm launch <slot> --incognito     start with an empty throwaway profile, deleted on close
cdpm launch <slot> --human         human input: curved mouse paths, wheel scrolling, random timing (windowed only, remembered across restarts, a bit slower; --human off)
cdpm launch <slot> --browser brave start in another Chromium browser (brave, edge, chromium)
cdpm browser                       list installed browsers
cdpm close <slot...> | --all       close gracefully
cdpm pause <slot...> | --all       pause: stop all agent actions on the slot immediately
cdpm resume <slot...> | --all      resume: wake the waiting agents
cdpm purge <slot>                  delete a closed slot's profile
cdpm downloads <slot> <folder>     save that slot's downloads to a folder (from its next launch; --reset: default folder)
cdpm status | statusline
cdpm observe [slots...] [--cols N] observer (live tab view and management; --interval S, --bg KIND, --device NAME|this, --port N, --stop to close). With an observer open, changes it in place
cdpm serve [--slots 3-7] [--allow upload]  let your other PCs (same Tailscale account) use this PC's slots; runs in the background (--status, --log, --stop). Phone observer: Tailscale address:14900 (--observe-port N|off)
cdpm remote                        list your devices and which run cdpm serve (cdpm remote name <device> <short>: short name)
cdpm statusline-setup              turn on the slot display in Claude Code's status line (backs up settings)
```

Data lives in `%LOCALAPPDATA%\cdpm\` on Windows `~/Library/Application Support/cdpm/` on macOS and `~/.cdpm/` on Linux (`CDPM_HOME` overrides): `registry.json`, `messages\<slot>.jsonl` (last 500 lines once over 1000) and `messages\<slot>.cursors.json` (read position per agent, latest 200), `locks\` (per-tab and per-slot lock files so Claude sessions never drive one tab, or start/close one slot, at once; removed when the action ends, leftovers of dead processes cleaned every minute), `profiles\<slot>\`, `icons\`, `auto-setup.json` (which setup version ran and which items CDPM added, so removed items are not brought back), optional `config.json` (`chromePath`, `extraArgs`).

## macOS

- Launching, driving, network tools, agent messaging and the status line work the same as on Windows.
- Each slot's Dock icon is set to the same slot-colored numbered icon as on Windows, through Chrome's own CDP command `Browser.setDockTile` (no app copying or re-signing). It returns to the normal Chrome icon if Chrome restarts outside CDPM, and is set again the next time CDPM launches or attaches. This code runs only on macOS.
- Following the Mac convention, closing a slot's window (red button, Cmd+W) keeps the slot; the status line keeps showing the last-used tab title. Quitting Chrome with Cmd+Q ends the slot and removes it. (On Windows, closing the last window ends the slot.)
- Chrome on macOS doesn't run editing shortcuts from key events alone, so `Meta+A` (select all), `Meta+Z` (undo), `Meta+←/→`, `Option+←/→` and similar also send the matching Chrome editing command with the same key event — the same thing a person pressing the key gets.
- Arrow keys on a `<select>` open the macOS popup menu, so `browser_select` types the start of the option text instead. If an earlier option shares that prefix, it sets the value directly and says so.

## What CDPM does not do / refuses

- No user-agent or fingerprint changes, device emulation or Chrome patching, and no page script changes.
- No silent changes to Claude Code's permissions: the allow list is only touched when you run `cdpm allow-tools`.
- Things you click yourself open as usual. Only while an agent action runs, CDPM keeps OS windows from appearing:
  - File pickers are intercepted however the action opens them (click, Enter on a file input, form submit), with a hint to use `browser_upload`.
  - `window.print()` opens print preview, and the tab stops answering input until it is closed. CDPM does not override the page's `print` (a page could see that) and does not close the preview. When one opens during an action, the action returns at once with a note, and the header names the tab while it stays open, so the agent can tell the user. `browser_wait` stops when one appears. Use `browser_pdf` for a PDF.
  - Date, time and color inputs are not clicked (they open a picker); `browser_type` sets their value (`#ff0000` for colors).
  - Browser shortcuts such as `Ctrl+S`/`Ctrl+O`/`Ctrl+P` sent over CDP do not trigger Chrome's save/open/print windows.
- Known limits: a button whose JavaScript navigates to an external-program scheme (`mailto:` etc.) is not caught in advance (links are); HTTP authentication prompts cannot be filled by an agent.
- Launch flags are only `--remote-debugging-port`, `--user-data-dir`, `--no-first-run`, `--no-default-browser-check`, `--window-name` (plus `--headless --window-size=1920,1080` on request, and `--proxy-server` + `--force-webrtc-ip-handling-policy=disable_non_proxied_udp` only when the user asks for a proxy; headless Chrome still reports `HeadlessChrome`).
- Never changes window size/position/state, viewport, or zoom; if a click makes the page fullscreen, it is exited immediately. (Human-input slots bring their own window to the front while acting, and a window that was fully covered is moved 1 px and straight back so Chrome repaints it.)
- No `Runtime.enable`; helper scripts run in an isolated world.
- If Chrome updates itself while a slot is running (Windows swaps `chrome.exe`), the old browser can no longer start renderers, so new tabs hang blank. CDPM compares the running version with the installed one (on attach, and whenever the `chrome.exe` file changes, checked every 10s from file info only) and restarts that slot on the new version, reopening its tabs in order (logins are kept; proxy slots are only reported).
- Chrome permission bubbles are browser UI, so they never show up in snapshots or screenshots and page tools can't click them, while the page waits on them. On Windows, CDPM spots them (a small window owned by the slot's Chrome whose title contains a tab's host, so translate or password bubbles are ignored and the Chrome language doesn't matter), warns in the result header, stops `browser_wait` as soon as one appears, and lets Claude press a button with `browser_permission` (UI Automation; works while the window is minimized or covered). Claude asks before allowing camera, microphone or location the user didn't ask for.
- Dialogs (alert/confirm/prompt/beforeunload) are reported, never handled automatically. Claude reads the message and handles it itself with `browser_dialog` (accept or dismiss); it asks the user only when the dialog would confirm something irreversible the user did not ask for (a payment, a deletion).
- Refuses: `mailto:`/`tel:`/app-scheme links and addresses in click, navigate, launch start pages and new tabs (would launch other programs), clicking `<select>` (popup), `Ctrl+C/X/V`/`Shift+Insert` (user clipboard). Downloads triggered by navigation are reported with the file name.

## Verification

96 unit and 66 integration tests (`npm test`, `npm run test:integration`, real Chrome on test ports 29222+). Long-running checks (`npm run test:long`, ~20 min): 4,000 rounds on an SPA that replaces its DOM, with a new agent name every round, kept the CDPM server heap within a fixed band (26–39 MB, no upward trend) and the page at 1,421 DOM nodes / 0.8 MB JS heap; 3 sessions sharing one slot for 600 rounds each (1,800 tabs opened and closed, the slot restarted 3 times) stayed at ~20 MB heap per session with no lock files or tabs left behind. A 15-subagent, 30-slot concurrent run confirmed that all 30 windows' position/size/state and all 52 tabs' viewport (`innerWidth×innerHeight`) and zoom were unchanged.

## License

MIT
