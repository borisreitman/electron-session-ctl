# electron-session-ctl

Drive an Electron app from the shell or from Node, for integration tests, with plugins that give a logical view of a
particular app.

```
you / test / agent --> CLI (Node) --local socket--> hook in the app's main process --> windows, menus, dialogs
```

- **An add-on runs inside the app.** You install it on the computer; the app needs no code for it. No sidecar, browser
  extension, debugging port or macOS permission.
- **You start the app** however you usually do.
- **Trusted input.** Clicks and keys go through the DevTools Protocol from inside the process.
- **JSON output.** Errors are `{"error": ...}` with a non-zero exit status; 124 is a timeout.
- **No npm dependencies.** The app brings its own Electron.

## License

[MIT](LICENSE).

## Requirements

Node 20 or later, and an Electron app. Tried on macOS with Node 20 and Electron 45, and on Windows 11 with Node 22.
Linux has not been tried. The examples use a Unix shell; for Windows, see [On Windows](#on-windows).

## How to use

### 1. Set up, once

```bash
cd ~/work/electron-session-ctl
cp doc/electron-session-ctl ~/bin/ && chmod +x ~/bin/electron-session-ctl    # ~/bin must be on your PATH
(cd sample-app && npm install)                                               # only for trying the sample
```

Without the copy, write `node ~/work/electron-session-ctl/cli/cli.js` for `electron-session-ctl`.

#### On Windows

The same commands work, with these differences. Copy the repository to the machine, then in PowerShell:

```powershell
cd $env:USERPROFILE\Downloads\electron-session-ctl
copy doc\electron-session-ctl.cmd "$env:LOCALAPPDATA\Microsoft\WindowsApps\"   # a folder on your PATH
electron-session-ctl addon install       # copies the hook to %LOCALAPPDATA%\electron-session-ctl\addon
Add-Content $PROFILE (electron-session-ctl addon env)                          # or run the line in one shell only
```

`addon env` prints a PowerShell line there. The wrapper looks for the repository in
`%USERPROFILE%\Downloads\electron-session-ctl`; set `ELECTRON_SESSION_CTL_ROOT` if it is elsewhere. The app and the
commands must run as the same user. An SSH shell has no desktop, so start the app from the desktop session.

### 2. Install the add-on, once

```bash
electron-session-ctl addon install       # copies the hook to ~/.electron-session-ctl/addon
```

### 3. Enable it in your shell, once

Add the line that `electron-session-ctl addon env` prints to your shell profile, and open a new shell:

```bash
electron-session-ctl addon env >> ~/.zshrc       # or ~/.bashrc
```

**Or enable it for one project only,** with [direnv](https://direnv.net) installed and hooked into your shell. In the
app's folder:

```bash
electron-session-ctl addon env > .envrc          # >> if the folder already has one
direnv allow                                     # again after each change to .envrc
```

A shell then has the line while it is in that folder or below, and apps started elsewhere are left alone. Add `.envrc`
to the app's `.gitignore`, or keep it to your clone in `.git/info/exclude`. To try this with the sample app:

```bash
cd sample-app && cp .envrc.example .envrc && direnv allow
```

The sample's file also sets [`ELECTRON_SESSION_CTL_SESSION`](#electron_session_ctl_session).

Either way, your app needs no code or dependency for it. [The add-on](#the-add-on) says how this works.

### 4. Start your app as you always do, from such a shell

```bash
(cd sample-app && npx electron .) &              # or npm start, your IDE, a debugger, ...
electron-session-ctl wait --timeout 30           # until it is up, with a loaded window
electron-session-ctl sessions                    # what is running: here, esc-sample-app-dev
```

### 5. Look, act, wait, look again

```bash
electron-session-ctl snapshot --text                      # controls, with refs such as w1d1e2
electron-session-ctl type testid:name-input "Ada"
electron-session-ctl click testid:greet
electron-session-ctl wait --text "Hello, Ada!"
electron-session-ctl text                                 # everything shown
electron-session-ctl screenshot shot.png
```

A target is a ref from `snapshot`, a `data-testid`, an id or the exact name of a control. Test ids last longest, so add
them to your app where you test it.

### 6. Files, menus and windows

```bash
echo hello > note.txt
electron-session-ctl upload testid:file note.txt          # a file input, or a button that asks for a file
electron-session-ctl menu click Items Clear

electron-session-ctl click testid:new-note                # opens a second window
electron-session-ctl -w "Sample note" wait
electron-session-ctl windows
electron-session-ctl -w "Sample note" type testid:note-input "hi"     # with two windows, say which
electron-session-ctl -w "Sample note" close
```

### 7. Finish

```bash
electron-session-ctl quit                       # or close the app yourself
electron-session-ctl quit --all                 # every running app
```

With two apps running, add `-s <session>` to each command ([Several apps](#several-apps)).

### 8. Make it a test

A shell script stops at the first command that fails, including a `wait` that times out. Run it from your app's folder:

```bash
#!/usr/bin/env bash
set -euo pipefail
export ELECTRON_SESSION_CTL_SESSION=greet-test          # names the app started here, and every command's target

npx electron . --user-data-dir="$(mktemp -d)" &         # empty user data, so each run starts alike
electron-session-ctl wait --timeout 30
trap 'electron-session-ctl quit' EXIT

electron-session-ctl type testid:name-input "Ada"
electron-session-ctl click testid:greet
electron-session-ctl wait --text "Hello, Ada!"
```

For tests in Node, see [From Node tests](#from-node-tests). To replace repeated steps with commands such as
`plugin.sample greet Ada`, write a [plugin](#plugins).

### When something fails

| Message | What to do |
|---|---|
| `Several sessions, pick one with -s` | add `-s <session>` |
| `Several windows match; pick one with -w` | add `-w <id or title>`; the message lists them |
| `Stale ref` | the element or page is gone: take a new `snapshot` |
| `matches 3 elements` | use one of the refs listed, or a test id |
| `is covered by` | something lies over it, such as an overlay: close it, or wait for it to go |
| `Timed out` (exit code 124) | check with `text` or `screenshot` what is shown |
| `No answer ... Is a native dialog open` | close the dialog by hand; next time [queue an answer](#dialogs) first |
| `No running session` | see that the app is running, was started from a shell with [the line](#the-add-on) (with direnv, from the app's folder), and that `addon status` says `installed` and `enabled` |

## Running in the background

So that tests do not interrupt your typing, start the app with `ELECTRON_SESSION_CTL_BACKGROUND=1`, or call
`start({ background: true })`:

```bash
ELECTRON_SESSION_CTL_BACKGROUND=1 npx electron .
```

The app's first window comes to the front, so that you know the app is running. After 1.5 s the app takes the focus no
more: its windows stay visible, and commands work as usual. The app's code is not changed or patched.

- **macOS:** the app's activation policy becomes `prohibited`, so it cannot become the active app, and its later windows
  open behind the active app's. It has no Dock icon, is not in the app switcher, and `focus` has no effect. Asking the system to
  switch to it does not work either.
- **Windows and Linux:** each later window is made unable to take the focus. Not tried.

To look at an app in the background, reveal it, and hide it when you are done:

```bash
electron-session-ctl -s sample-test reveal     # to the front, and back in the Dock and the app switcher
electron-session-ctl -s sample-test hide       # in the background again
```

While revealed, the app is an ordinary one: a test running then can take the focus. `-w` picks the window that `reveal`
brings forward. `hide` also puts an app in the background that was not started there.

## The add-on

| Command | What it does |
|---|---|
| `addon install` | copy the hook to `~/.electron-session-ctl/addon` (Windows: `%LOCALAPPDATA%\electron-session-ctl\addon`), replacing an older one |
| `addon env` | print the line for your shell profile |
| `addon status` | whether it is `installed`, `upToDate` with this repository, and `enabled` in this shell |
| `addon uninstall` | remove it; apps then start without it |

Run `addon install` again after updating this repository. A running app keeps the hook it loaded until it restarts.

### How an app picks it up

The line adds `--require=.../addon/auto.js` to `NODE_OPTIONS`, so whatever you start from that shell inherits it,
through `npm run` and the like. `auto.js` does nothing except in the main process of an **unpackaged** Electron app,
where it starts the hook before the app is ready. It works with CommonJS and ES module apps; Electron 34 and 45 have
been tried.

- **Every unpackaged Electron app started from such a shell can be driven,** whichever project it is, and whichever
  servers and data it uses. To start one without the hook: `NODE_OPTIONS= npm start`.
- **An app started another way does not have it,** such as from the Dock, or from an IDE that does not get your shell's
  environment.
- To limit it to certain projects, put the line in their `.envrc` with [direnv](#3-enable-it-in-your-shell-once)
  instead of in your profile.
- To try it without changing your profile, run `eval "$(electron-session-ctl addon env)"` in one shell.
- `addon uninstall` leaves an empty `auto.js` behind, because Node does not start at all when `NODE_OPTIONS` names a
  missing file. The line checks for the file, so new shells are safe even if you delete the folder; shells already open
  are not. Remove the line first, then the folder.

The app is started as usual, so it uses its **usual user data**. For a test, give it other data, with Electron's
`--user-data-dir=<folder>` or `ELECTRON_SESSION_CTL_USER_DATA=<folder>`. An app that sets its own `userData` folder
later overrides both.

### Installed apps

A packaged app is left alone. A **test build** of one has to load the add-on itself, with these lines at the top of its
main process (after `'use strict'`, if the file has it):

```js
{
  const builtin = (name) => process.getBuiltinModule(name)
  const home = builtin('os').homedir()
  const base =
    process.platform === 'win32'
      ? builtin('path').join(process.env.LOCALAPPDATA || builtin('path').join(home, 'AppData', 'Local'), 'electron-session-ctl')
      : builtin('path').join(home, '.electron-session-ctl')
  const addon = builtin('path').join(base, 'addon', 'index.js')
  if (builtin('fs').existsSync(addon)) builtin('module').createRequire(addon)(addon).start({ allowPackaged: true })
}
```

They need `process.getBuiltinModule`, which older versions of Electron lack.

**Do not release a build with these lines.** It would run whatever is at that path in your users' home folders, and could
be driven by other programs there. Leave them out of release builds when you build.

## Several apps

Each running app is a **session** with a name, much like a profile in
[browser-session-ctl](../browser-session-ctl). An installed app and a development copy of it get different names:

| The app | Name |
|---|---|
| run from sources | `<app>-dev` |
| a built test build | `<app>-installed` |
| started with `$ELECTRON_SESSION_CTL_SESSION`, or `start({ session })` | that name |

`<app>` is `app.getName()` in lower case. If such a name is in use, a second copy gets `-2`, `-3`, ... A name given
explicitly that is in use is refused: that copy runs without the hook.

```bash
electron-session-ctl sessions                             # name, app, version, packaged, appPath, pid
electron-session-ctl -s myapp-dev snapshot
electron-session-ctl -s myapp-i click testid:save         # a unique beginning is enough
```

- **With several running, `-s` is required.** The tool never guesses between them.
- **With only one running, `-s` can be left out,** whichever it is. In test scripts, always name the session, so that a
  script meant for one copy cannot act on another.
- Two copies that share a user data folder may not both start, if the app allows only one instance. Give one of them
  [other data](#how-an-app-picks-it-up).

### Stopping several

```bash
electron-session-ctl sessions                             # what is running
electron-session-ctl quit myapp-dev myapp-inst            # these two
electron-session-ctl quit --all                           # every one
```

Each app is asked to exit, and killed if it is still there after `--timeout` (10 s). They are stopped at the same time,
and the answer lists each, with whether it was `killed`. A name is a unique beginning, as with `-s`; if one fits no app,
or several, nothing is stopped. Names and `--all` ignore `$ELECTRON_SESSION_CTL_SESSION`, and are not combined with `-s`.
Only apps in `sessions`, which run the hook, are stopped.

In Node, `quitSeveral(['myapp-dev', 'myapp-inst'])` does the same, and `quitSeveral()` stops all.

### ELECTRON_SESSION_CTL_SESSION

This environment variable holds a session name. It is read in two places:

| Read by | What it does |
|---|---|
| an app, as it starts | its session gets this name, instead of `<app>-dev` or `<app>-installed` |
| the command, each time you run it | it goes to this session, as if given with `-s`. An `-s` on the command wins |

So one setting names the app you start and points your commands at it. For one shell:

```bash
export ELECTRON_SESSION_CTL_SESSION=sample-test
npx electron . &                                     # its session is sample-test
electron-session-ctl wait --timeout 30
electron-session-ctl snapshot --text                 # goes to sample-test, whatever else is running
unset ELECTRON_SESSION_CTL_SESSION
```

For one project, put the `export` line in its `.envrc`, as
[`sample-app/.envrc.example`](sample-app/.envrc.example) does, and run `direnv allow`.

- **Every app started where it is set asks for that name.** If the name is in use, that copy runs without the hook and
  cannot be driven. To start a second copy, give it its own name:
  `ELECTRON_SESSION_CTL_SESSION=sample-two npx electron .`
- **To name an app only,** set it on the line that starts the app, as above. Commands run afterwards do not see it.
- **A command takes a unique beginning** of a name, here as with `-s`. An app takes the value as its whole name: letters,
  digits, `.`, `_` and `-`, beginning with a letter or digit.

## Commands

| Command | What it does |
|---|---|
| `addon install\|env\|status\|uninstall` | [the add-on](#the-add-on) |
| `quit`, `sessions` | stop it (killed after `--timeout`, 10 s); list running apps |
| `quit <name>...`, `quit --all` | stop [the apps named](#stopping-several), or every running one |
| `status`, `windows` | app, versions, windows |
| `focus`, `close` | bring a window to the front; close it as its close button would |
| `reveal`, `hide` | bring an app that is [in the background](#running-in-the-background) forward; send it back |
| `snapshot [--text]` | controls on screen, with refs |
| `find <target>`, `text` | matching elements; the visible text |
| `click <target>` | refused if disabled or covered |
| `type <target> <text> [--append] [--submit]` | replace a field's contents, or add to them; picks an option of a `<select>` |
| `type --focused <text>` | type into whatever has the focus |
| `upload <target> <file>...`, `drop <target> <file>...` | [give the app files](#files) |
| `press <key>...` | `Enter`, `Tab`, `Escape`, `ArrowDown`, `Shift+Tab`, `a`, ... |
| `wait [--text S]... [--target T]... [--gone]` | all must hold; `--timeout`, 10 s. With only `-w`, until that window opens or closes; with nothing, until the app is up |
| `screenshot [path]` | PNG of the window |
| `eval <expression> [--main]` | in the page, or in the main process, where `electron` and `require` are in scope |
| `menu`, `menu click <menu> <item>...` | the application menu |
| `dialog ...` | [native dialogs](#dialogs) |
| `logs [--since SEQ]` | console messages of the pages |
| `plugins`, `plugin.<name> ...` | [plugins](#plugins) |

For the app, see [Several apps](#several-apps); for the window, [Several windows](#several-windows).

**Targets:** a ref (`w1d1e4`), `testid:X` (`data-testid`), `id:X`, `text:X` (exact name), `css:SELECTOR`, or a bare test id,
id or name. A target matching several elements is refused. A ref stays with its element until the element or page is
gone, then it is stale. Prefer test ids.

## Several windows

`-w` names the window:

| `-w` | Matches |
|---|---|
| `3` | the window with that id, as `windows` lists it |
| `Settings` | the window with that title; failing that, those whose title contains it |
| `url:settings.html` | windows whose address contains it |

- **With several windows open, `-w` is required.** The tool does not pick the focused one, so a test does not depend on
  where the focus happens to be. Several matches are refused; use the id.
- **A ref carries its window** (`w3d7e2` is in window 3), so it needs no `-w`, and is refused with another window's.
  After a reload or a closed window it is stale.
- **A window need not be in front.** Each one that gets input behaves as focused, and several can be driven at once.

```bash
electron-session-ctl -w Sample click testid:new-note
electron-session-ctl -w "Sample note" wait                      # until it is open
electron-session-ctl -w "Sample note" type testid:note-input hi
electron-session-ctl -w "Sample note" close
electron-session-ctl -w "Sample note" wait --gone
```

In plugins and tests, `app.inWindow(w)` is the same app with another window:

```js
const note = app.inWindow('url:note.html')
await note.wait()
await note.click('testid:save')
```

`logs` with `-w` keeps to that window's messages. `menu click` passes the window to the item and asks for it to be
focused; macOS may not move the focus if another app is in front. `dialog open|save|message` with `-w` keeps the answer
for a dialog that has that window as parent.

## Files

```bash
electron-session-ctl upload testid:avatar photo.png            # a file input, hidden or not
electron-session-ctl upload "Browse" a.pdf b.pdf               # a button that asks for files
electron-session-ctl drop testid:dropzone report.pdf           # drag and drop
```

`upload` handles what the target turns out to be, and says which in `via`:

| The target is | What happens | `via` |
|---|---|---|
| a file input | the files are set on it, and it fires `input` and `change`. It may be hidden; `snapshot` lists it as `hidden` | `input` |
| something that opens the page's file chooser | it is clicked, and the chooser is answered without opening | `chooser` |
| something that makes the main process call `dialog.showOpenDialog` | it is clicked, and the dialog is [answered](#dialogs) | `dialog` |

If a click leads to neither within 5 s, the command fails. Paths are relative to the current folder. A file that does not
exist is refused, as are several files for an input that takes one. The input's `accept` list is not checked.
`showOpenFilePicker` (the File System Access API) has not been tried.

## Dialogs

Native dialogs are outside the page, so say beforehand what the next one returns:

```bash
electron-session-ctl dialog open /path/report.pdf     # or: dialog open --cancel
electron-session-ctl dialog save /path/out.csv        # or: dialog save --cancel
electron-session-ctl dialog message "Delete"          # the button's label
electron-session-ctl dialog log                       # which dialogs the app asked for
electron-session-ctl dialog reset
```

Each answer is used once. **With none queued, the real dialog opens** and waits for a person. An app that copied
`dialog.showOpenDialog` into its own variable before the hook started is not covered.

## Plugins

A plugin is `<name>.js`, holding what is specific to one app under test. It runs in the CLI's Node, not in the app.
Keep it in this repository's `plugins/` folder, so that the app's repository needs nothing, or in the app's own
`automation/` folder if its developers prefer.

```js
module.exports = class Plugin {
  constructor(app) { this.app = app }
  help() { return { methods: { greet: 'greet <name>' } } }
  async greet(name) {
    await this.app.type('testid:name-input', name)
    await this.app.click('testid:greet')
    await this.app.wait({ text: `Hello, ${name}!` })
    return { greeted: name }
  }
}
```

Folders are searched in this order: `--plugin-dir`, `$ELECTRON_SESSION_CTL_PLUGINS`, `automation/` in the folder the
session's app runs from (`appPath` in `sessions`), then `plugins/` here. If the app does not run from your repository's
folder, as with a built app, name your `automation/` folder with one of the first two. A plugin is chosen by the name in
the command, not by which app is running. Every public method is a command (`say-hello` calls `sayHello`); arguments
arrive as strings.

| `app` offers | |
|---|---|
| look | `status()`, `windows()`, `snapshot()`, `find(target)`, `text()`, `screenshot(file)`, `logs(since)` |
| act | `click(target)`, `type(target, text, {append, submit})`, `press(...keys)`, `menu()`, `menuClick(...labels)` |
| wait | `wait({text, target, gone, timeout})`, `waitFor(fn, {timeout, what})` |
| files | `upload(target, ...files)`, `drop(target, ...files)` |
| dialogs | `answerOpenDialog(...paths)`, `answerSaveDialog(path)`, `answerMessageBox(label)`, `dialogLog()`, `dialogReset()` |
| inside | `page(fn, ...args)` in the page's world; `main(fn, ...args)` in the main process, as `fn(electron, ...args)` |
| windows | `inWindow(w)`, `focus()`, `close()` |

Functions given to `page` and `main` are sent as source text: they cannot use variables from around them, and their
arguments and results must survive JSON or IPC copying.

[`sample-app/automation/sample.js`](sample-app/automation/sample.js) is a complete example, kept with its app.
[`plugins/sample-note.js`](plugins/sample-note.js) is one kept here, for an app with several windows:

```bash
electron-session-ctl plugin.sample-note create Buy milk       # { "note": "2", "saved": "Buy milk" }
electron-session-ctl plugin.sample-note check 2 Buy milk
electron-session-ctl plugin.sample-note home                  # close every note
```

## From Node tests

```js
const { waitForApp, quit } = require('electron-session-ctl')
// start the app your way, with ELECTRON_SESSION_CTL_SESSION=test in its environment
const app = await waitForApp({ session: 'test' })
await app.click('testid:greet')
await quit('test')
```

[`tests/e2e.test.js`](tests/e2e.test.js) does this with `node:test`. Install with
`npm install -D /path/to/electron-session-ctl`.

## Security

**The hook lets its user run any code in the app. Never ship it enabled.** With the line in your shell profile, Node
runs `auto.js` from your home folder in every Node program started there, and unpackaged Electron apps run the hook. So
whoever can change those files can run code as you.

- It listens on a socket in a folder open to your user only (on Windows, a randomly named pipe), and every request needs
  a token made at each start, kept in `~/.cache/electron-session-ctl` in a file only you can read.
- Any program running as you can read that token.

## Limits

- A packaged app cannot be driven unless it is a test build. Building a macOS bundle for the tests is the only built app tried.
- System permission prompts, Keychain, notifications, the tray and other apps are out of reach.
- Menu items with a built-in `role` cannot be clicked; use `eval --main`.
- `snapshot` and targets cover the top document only: not iframes, shadow roots or `<webview>`.
- Only `BrowserWindow`s are listed. Pages in a `WebContentsView` or `BrowserView` inside one cannot be driven yet.
- Input uses the DevTools Protocol debugger of the window. Using it with DevTools open has not been tried.

## Development

```bash
npm test      # drives the sample app; opens its window briefly
```

| Path | Contents |
|---|---|
| `cli/` | the command (`cli.js`), app operations (`app.js`), the socket client, plugins |
| `hook/` | the add-on, which runs in the app: the preload (`auto.js`), the server (`index.js`), the page part (`page.js`), key events |
| `plugins/` | plugins for particular apps: so far one for the sample app's note windows |
| `sample-app/` | a small app and its plugin |
| `tests/` | end-to-end tests against the sample app |
