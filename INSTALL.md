# Installing Tellcut

Tellcut is a video editor you use in your browser, with an agent beside it that can do the editing for you. Everything lives in one `tellcut` folder. Do the steps below once and it's ready.

> If you already use Codex or Claude Code, you can ask it to install Tellcut. See [README › Option 1](README.md#option-1-ask-a-coding-assistant-to-install-tellcut).

## 1. Install these first

| You need | Notes |
|---|---|
| Windows 10 or 11 (64-bit), or macOS 14 or later (Apple silicon) | Tested on macOS 26. On macOS 14 and 15 Homebrew has no ready-made ffmpeg-full, so it compiles it from source, which takes long; Intel Macs are untested. On a Mac, see [On a Mac](#on-a-mac) for the two extra things to install |
| [Node.js](https://nodejs.org/) 24 or later | The LTS version is fine. Check it with `node -v` in a terminal |
| [Google Chrome](https://www.google.com/chrome/) | Exporting video needs the regular Chrome (Chromium won't do) |
| **One signed-in chat engine** | The default is [Codex CLI](https://developers.openai.com/codex/cli/) with access to GPT-6.3 Astra. [Claude Code](https://code.claude.com/docs/en/setup) 2.1.242 or later is also supported. |
| About 4 GB of disk space and an internet connection | The first install downloads about 2 GB |

You don't need to install Python, ffmpeg or uv yourself: step 3 downloads them into the `tellcut` folder (on a Mac, all but ffmpeg).

### Choose a chat engine

For **GPT-6.3 Astra**, install Codex CLI after Node.js. Sign in with ChatGPT or use your existing Codex login.

```sh
npm install -g @openai/codex
codex login
codex login status
```

For **Claude Code**, install it using the [Claude Code setup guide](https://code.claude.com/docs/en/setup), run `claude` and sign in. Select Claude Code in Tellcut’s chat before sending a message. You can install both engines and switch in the same menu.

### On a Mac

With [Homebrew](https://brew.sh/):

```
brew install node@24
brew install --cask google-chrome
brew install ffmpeg-full
xcode-select --install
```

- If `brew` isn't found after installing Homebrew, do what its installer showed under **Next steps**: on Apple silicon, add `eval "$(/opt/homebrew/bin/brew shellenv)"` to `~/.zprofile` (`/usr/local/bin/brew` on Intel) and open a new terminal.
- `node@24` is keg-only: add `export PATH="$(brew --prefix node@24)/bin:$PATH"` to `~/.zshrc`, open a new terminal and check `node -v`.
- ffmpeg is Homebrew's `ffmpeg-full`: the plain `ffmpeg` formula has neither vid.stab (the stabilised cuts use it) nor `drawtext`. `ffmpeg-full` is keg-only, so it sits beside a plain `ffmpeg` you may already have without replacing it, and Tellcut finds it in `/opt/homebrew/opt/ffmpeg-full/bin` (or under `HOMEBREW_PREFIX`, or `/usr/local` on Intel) by itself.
- `xcode-select --install` gives you the Swift compiler: text recognition uses the Mac's built-in Vision through a small program (`tools/mac/ocr.swift`) that Tellcut builds into `.cache/bin/` the first time it is used. Skip it if `xcrun swiftc --version` already works.
- Git comes with Xcode's command line tools, so `git clone` in step 2 works once they are installed.

## 2. Get Tellcut

- **With [Git](https://git-scm.com/downloads/win)** (easier to update later): in a terminal, go to where you'd like the folder and run `git clone https://github.com/samuel325365/Tellcut.git`.
- **Without Git**: on <https://github.com/samuel325365/Tellcut>, click the green **Code** button → **Download ZIP**, and unzip it wherever you like.

Either way you get a folder holding `package.json`, `README.md` and this file; that's the `tellcut` folder the rest of this page means.

## 3. Install

Open a terminal (PowerShell or Windows Terminal; Terminal on a Mac) in the `tellcut` folder (on Windows, right-click an empty spot in the folder → **Open in Terminal**) and run:

```
npm run setup
```

It will:

1. Install the npm packages.
2. Download uv and ffmpeg into `vendor/` (each file is checked against its SHA-256 and rejected if it doesn't match). On a Mac only uv: ffmpeg is the one you installed with Homebrew.
3. Set up Python: Python 3.12 itself goes into `vendor/python`, the packages into `.venv/`.
4. Download the speech recognition model (about 1.6 GB) into `models/whisper/`, and the face detection model (about 4 MB, used for stickers that follow a mouth and for keeping faces in frame in vertical) into `models/mediapipe/`.
5. Download the fonts and build the player and the editor.
6. Finish with a table that ticks or crosses each item. Every cross comes with what to do about it.

It takes about 10–20 minutes, mostly downloading. If it gets interrupted, just run `npm run setup` again: whatever is already installed is skipped.

The final checks use `codex login status` and `claude auth status --json` for installed engines. The checks send no model requests. Run `npm run setup -- --no-login` to check CLI versions without checking sign-in.

## 4. Start

```
npm run server
```

Then open <http://127.0.0.1:5174/editor/> in your browser.

- **Home page**
  - Your projects are listed on the left.
  - In the chat on the right, **＋** picks footage from your computer (videos, photos, music, from any folder). Then tell the agent what you'd like to make.
  - The menu above the chat switches between **Home** and a project's conversation (the same thread as in that project's editor), so you can carry on from the home page.
  - **Block gallery** lets you see, hear and try every effect, sound and music style.
- **Choose an engine** in the home or editor chat and describe your film. Tellcut runs GPT-6.3 Astra through `codex exec --json` by default. Choosing Claude Code uses `claude -p`. After footage analysis, the assistant prepares a storyboard and a first cut. Open the project to review, adjust and export it. See [Usage and cost](README.md#usage-and-cost) for token counts and cost estimates.
- The server only accepts connections from this computer. To stop it, press Ctrl+C in the terminal (on a Mac too: Control+C).
- To use another port: `npm run server -- --port 5200`.

Footage can live in any folder. If you'd like to keep it in one place, create a `sources` folder inside `tellcut`: git ignores it, and the import window lists it directly.

## 5. Example projects (optional)

Finished films made in Tellcut, as projects you can open, play and take apart:

- `npm run examples` lists them
- `npm run examples -- <name>` downloads one into your projects
- `npm run examples -- --all` downloads them all

Each comes with its footage and its finished film (in the project's `exports/`). Open it from the home page like any project of yours; the first time, Tellcut analyses its footage again. A project with the same name already in `projects/` is never overwritten.

## If something goes wrong

Run this first:

```
npm run doctor
```

It only checks; it doesn't install anything. It lists what's wrong and how to fix it. Common cases:

| Problem | What to do |
|---|---|
| Google Chrome not found | Install Chrome. If it's installed somewhere unusual, set the environment variable `TELLCUT_CHROME` to the path of `chrome.exe` (on a Mac, `…/Google Chrome.app/Contents/MacOS/Google Chrome`) |
| ffmpeg is crossed with "no stabilisation (vid.stab)" (Mac) | The plain Homebrew ffmpeg is being used: `brew install ffmpeg-full` |
| Codex unavailable | Run `codex --version` and `codex login status`. Run `codex login` if needed. A successful login does not guarantee model access. If the account lacks GPT-6.3 Astra access, choose another signed-in engine in chat. |
| Claude Code not found, too old, or not signed in | Install Claude Code (if it's too old, run `claude update`), then run `claude` in a terminal and sign in |
| Downloads fail (a company network blocks them) | Run `npm run setup` again. If your network goes through a proxy, set `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1` first. If it still fails, install ffmpeg 8 and uv yourself and point `TELLCUT_FFMPEG`, `TELLCUT_FFPROBE` and `TELLCUT_UV` at them; setup won't download them again |
| The picture doesn't match the code, or an export uses an old effect | `npm run build:player`, then `npm run build:editor` |
| The port is already in use | `npm run server -- --port <another number>` |
| Node.js is marked `!` ("update Node.js to 24.22.2 or later", Windows) | Not required, but older Node 24 on Windows now and then dies with a crash code 0xC0000409 when many connections open and close (the test suite does this). Install the current Node 24 LTS |
| "Text recognition" is crossed on a Mac | Run `xcode-select --install` (the Swift compiler builds the small Vision program), then `npm run doctor` again |
| "Text recognition" is crossed on Windows ("Windows built-in OCR: no text recognition for zh-Hant-TW") | In Windows Settings → Time & language → Language & region, add "Chinese (Traditional, Taiwan)" and install "Optical character recognition" in its language options. Tellcut works without it; `check` just can't tell whether bleeped words show through the source's own subtitles |

Environment variables you can set:

| Variable | What it does |
|---|---|
| `TELLCUT_FFMPEG`, `TELLCUT_FFPROBE` | Use your own ffmpeg / ffprobe |
| `TELLCUT_UV` | Use your own uv |
| `TELLCUT_CHROME` | Where Chrome is |
| `TELLCUT_CODEX` | Path to the Codex executable. Specify just the executable, without arguments. |
| `TELLCUT_CLAUDE` | The command that starts Claude Code |
| `TELLCUT_WHISPER_MODEL` | Use another speech recognition model, such as `small`. It's downloaded into `models/whisper/` the first time it's used |
| `TELLCUT_MODELS_DIR` | Where the models live (default `tellcut/models`); setup, doctor, speech recognition and face detection all look here |
| `TELLCUT_CONTACT` | The contact (an email or a URL) that outside sources such as Wikimedia receive in the identifying header of each download. Without it, `contact` in `sources.local.json` is used |
| `PIXABAY_API_KEY`, `FREESOUND_API_KEY`, `CARTO_API_KEY` | Keys for outside sources (the `keyEnv` in `sources.json`). Without them, `keys` in `sources.local.json` is used; a source with no key can't be used. Where to get each key: [README › Outside media sources](README.md#outside-media-sources) |
| `ELEVENLABS_API_KEY` | The key for ElevenLabs voice-over (when `providers.json` uses `elevenlabs`). Without it, `keys.elevenlabs` in `sources.local.json` is used. See [README › ElevenLabs voice-over](README.md#elevenlabs-voice-over) |
| `TELLCUT_URL` | The Tellcut server the command-line tools (`npm run tellcut`, `new`, `inspect`) talk to. Without it they find the server running on this computer (`.cache/server.json`), and fall back to `http://127.0.0.1:5174`; the page chat sets it to the current server. You normally don't need it |

## What setup creates

`node_modules/`, `vendor/`, `.venv/`, `.cache/`, `models/`, `apps/*/dist/` and `apps/player/public/fonts/` are all made by `npm run setup` and aren't in git. If one breaks, delete it and run `npm run setup` again.

Your work is in `projects/<project>/`:
- `project.json` is the project itself.
- `media/` holds the footage you imported or that was generated.
- `exports/` holds the exported videos.

## Updating

Get the new version of `tellcut` (`git pull` in the folder if you cloned it, or download the ZIP again), then run `npm run setup` again. It adds new packages and versions and keeps what you already have.
