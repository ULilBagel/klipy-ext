# Klipy GIFs — a GIF picker in the GNOME top bar

A GNOME Shell extension that puts a GIF search in the top bar, powered by the
[KLIPY](https://klipy.com) API. It is modelled on the old Tenor menu-bar app for
macOS: click the icon (or press a shortcut), type, click a GIF, and it is on your
clipboard ready to paste into Slack, Discord, Element, email, wherever.

![Trending view](docs/screenshot-trending.png)

![After copying a GIF](docs/screenshot-copied.png)

## Features

- **Trending** GIFs when the popup opens, **live search** as you type (debounced).
- **Animated previews** (always / only under the pointer / never).
- **Infinite scroll** through result pages.
- **One click to copy.** Left click copies the GIF link as text (chat apps unfurl
  it into the GIF). Right click copies the GIF file itself as `image/gif` data.
  Both are configurable, and the two are swapped if you prefer.
- **Global shortcut** to open the picker (default `Super+G`).
- Keyboard friendly: the search box has focus when the popup opens, `Down`
  moves into the grid, arrow keys move between GIFs, `Enter` copies, `Esc` closes.
- On-screen confirmation when a GIF is copied, hovered titles in the footer.
- Preferences window (libadwaita): API key, content filter, country code, grid
  size, animation mode, copy behaviour, shortcut.

## Requirements

- GNOME Shell 48 – 51 (developed and tested on 51, Wayland).
- A free KLIPY API key from the [Partner Panel](https://partner.klipy.com/api-keys).
  Keys start in *Testing* mode, limited to 100 requests per hour, which is plenty
  for personal use. Request *Production* access there if you need more.

## Install

```bash
make install
```

This compiles the GSettings schema and copies the extension to
`~/.local/share/gnome-shell/extensions/klipy-gifs@local.dev/`. GNOME Shell only
scans that directory at startup, so on Wayland **log out and back in**, then:

```bash
gnome-extensions enable klipy-gifs@local.dev
```

Open the preferences (gear icon in the popup, or `gnome-extensions prefs
klipy-gifs@local.dev`) and paste your API key. That is all.

To build a zip for sharing or for extensions.gnome.org: `make pack`.

## How it works

```
klipy-gifs@local.dev/
├── extension.js     enable()/disable(): creates the client, the panel button and the keybinding
├── indicator.js     PanelMenu.Button with the popup: search entry, status line, scrolling grid, footer
├── gifGrid.js       GifGrid (St.Viewport + Clutter.GridLayout) and GifThumbnail (St.Button)
├── klipyClient.js   Soup 3 wrapper for /gifs/trending, /gifs/search, /gifs/share
├── utils.js         pickUrl(), systemLocale(), bytesFromDataUri()
├── prefs.js         libadwaita preferences window
├── schemas/         GSettings schema (org.gnome.shell.extensions.klipy-gifs)
├── icons/           top-bar icon
└── stylesheet.css
```

Thumbnails are decoded with GdkPixbuf (off the main thread via
`PixbufAnimation.new_from_stream_async`) and uploaded into an `St.ImageContent`
per frame; animation is a `GLib.timeout` driven by the GIF's own frame delays.
Each thumbnail shows KLIPY's tiny `blur_preview` immediately while the real image
downloads. When the popup closes, all thumbnails are destroyed so decoded frames
do not linger in the shell's memory, and media is re-fetched on the next open.

### KLIPY terms the code follows

KLIPY's [integration requirements](https://docs.klipy.com) are built in:

- Media is loaded straight from the URLs KLIPY returns and is never cached on disk.
- Results are shown in the order KLIPY returns them, without reordering or filtering.
- The search placeholder is "Search KLIPY" (required) and a "Powered by KLIPY"
  mark is shown in the footer.
- A random, stable `customer_id` (UUID) is sent so KLIPY can personalise trending
  and recents; no other identifying data is sent. You can regenerate it in the
  preferences.
- Shares are reported through the share-trigger endpoint, which improves ranking.

## Development

### Headless test harness

`make test` boots a **fully isolated** headless GNOME Shell (private config,
data and runtime dirs, keyfile GSettings backend, only this extension enabled),
starts a mock KLIPY API with generated GIFs, drives the popup over D-Bus and
writes screenshots and logs to `dev/out/`. It never touches your real session.

```bash
make test                                   # runs dev/scenario-smoke.sh
dev/sandbox.sh path/to/your-scenario.sh     # run any scenario
```

Inside a scenario you get `eval_js "<js>"` (runs inside the shell; `$IND` is the
indicator), `shot <name>` (screenshot) and `shell_errors`.

`dev/unsafe-mode@klipy-dev` is a tiny helper extension that turns on
`org.gnome.Shell.Eval` inside the sandbox. Do not install it in a real session.

### Testing against the real API in your session

Set the key once and the extension talks to api.klipy.com:

```bash
gsettings set org.gnome.shell.extensions.klipy-gifs api-key 'YOUR_KEY'
```

For offline hacking you can point the extension at the mock server instead:

```bash
python3 dev/mock_klipy.py --port 8765 --key testkey &
gsettings set org.gnome.shell.extensions.klipy-gifs api-base-url 'http://127.0.0.1:8765'
gsettings set org.gnome.shell.extensions.klipy-gifs api-key 'testkey'
```

(`gsettings reset org.gnome.shell.extensions.klipy-gifs api-base-url` to go back.)

Shell errors from the extension show up in `journalctl -f -o cat /usr/bin/gnome-shell`.

## Publishing

Before uploading to extensions.gnome.org, change the `uuid` in `metadata.json`
(and the directory name, `UUID` in the Makefile and `dev/sandbox.sh`) to
`klipy-gifs@<your-domain-or-github>` and fill in `url`.

## Licence

GPL-3.0-or-later.
