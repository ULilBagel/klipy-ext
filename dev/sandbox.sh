#!/usr/bin/env bash
# Boot an isolated, headless GNOME Shell with the extension enabled and a mock
# KLIPY server, then run a scenario script inside that environment.
#
#   dev/sandbox.sh dev/scenario-smoke.sh
#
# Isolation: GSettings use the keyfile backend under a private XDG_CONFIG_HOME
# (no dconf service, nothing written to the real database), the extension dir
# is a private XDG_DATA_HOME, and XDG_RUNTIME_DIR is private so the shell's
# wayland sockets and startup marker never touch the real session. The env is
# exported *before* dbus-run-session so the bus and everything it activates
# inherit it. Only our two extensions are enabled (distro overrides may enable
# others by default; they are noisy in headless mode).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$HERE")"
UUID="klipy-gifs@local.dev"
DEV_UUID="unsafe-mode@klipy-dev"
SCENARIO="${1:?usage: sandbox.sh <scenario.sh>}"
SCENARIO="$(cd "$(dirname "$SCENARIO")" && pwd)/$(basename "$SCENARIO")"
export OUT="${OUT:-$ROOT/dev/out}"
export PORT="${PORT:-8765}"
export KEY="testkey"
export UUID DEV_UUID ROOT HERE

if [[ -z "${KLIPY_TEST_SANDBOX:-}" ]]; then
    TMP="$(mktemp -d)"
    cleanup() {
        fusermount3 -u "$TMP/run/doc" 2>/dev/null || true
        fusermount3 -u "$TMP/run/gvfs" 2>/dev/null || true
        rm -rf "$TMP"
    }
    trap cleanup EXIT
    mkdir -p "$TMP/config" "$TMP/data/gnome-shell/extensions" "$TMP/cache"
    mkdir -m 0700 "$TMP/run"
    ln -s "$ROOT/$UUID" "$TMP/data/gnome-shell/extensions/$UUID"
    ln -s "$HERE/$DEV_UUID" "$TMP/data/gnome-shell/extensions/$DEV_UUID"
    export KLIPY_TEST_SANDBOX="$TMP"
    export XDG_CONFIG_HOME="$TMP/config"
    export XDG_DATA_HOME="$TMP/data"
    export XDG_CACHE_HOME="$TMP/cache"
    export XDG_RUNTIME_DIR="$TMP/run"
    export GSETTINGS_BACKEND=keyfile
    export GSETTINGS_SCHEMA_DIR="$ROOT/$UUID/schemas"
    unset DBUS_SESSION_BUS_ADDRESS WAYLAND_DISPLAY DISPLAY XDG_SESSION_ID
    # Keyfile backend needs no bus: seed settings before the shell starts.
    gsettings set org.gnome.shell enabled-extensions "['$DEV_UUID', '$UUID']"
    gsettings set org.gnome.shell.extensions.klipy-gifs api-base-url "http://127.0.0.1:$PORT"
    gsettings set org.gnome.shell.extensions.klipy-gifs api-key "$KEY"
    dbus-run-session -- "$0" "$SCENARIO"
    exit $?
fi

mkdir -p "$OUT"
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT

python3 -I "$HERE/mock_klipy.py" --port "$PORT" --key "$KEY" 2>"$OUT/mock.log" &
for _ in $(seq 1 100); do
    curl -fsS "http://127.0.0.1:$PORT/api/v1/$KEY/gifs/trending?per_page=1" >/dev/null 2>&1 && break
    sleep 0.2
done

gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x800 >"$OUT/shell.log" 2>&1 &
SHELL_PID=$!
for _ in $(seq 1 60); do
    if gdbus call -e -d org.gnome.Shell -o /org/gnome/Shell -m org.freedesktop.DBus.Properties.Get org.gnome.Shell ShellVersion >/dev/null 2>&1; then
        break
    fi
    kill -0 "$SHELL_PID" 2>/dev/null || { echo "gnome-shell died:"; tail -30 "$OUT/shell.log"; exit 1; }
    sleep 0.5
done
# Extensions are enabled asynchronously after startup.
for _ in $(seq 1 40); do
    state="$(gnome-extensions info "$UUID" 2>/dev/null | awk -F': ' '/State/ {print $2}')"
    [[ "$state" == "ACTIVE" || "$state" == "ERROR" ]] && break
    sleep 0.25
done
gnome-extensions info "$UUID" | grep -E "State|Error" || true
if [[ "$state" != "ACTIVE" ]]; then
    gdbus call -e -d org.gnome.Shell -o /org/gnome/Shell -m org.gnome.Shell.Extensions.GetExtensionInfo "$UUID" | tr ',' '\n' | grep -i error || true
    grep -A12 "Extension $UUID" "$OUT/shell.log" | head -30
    exit 1
fi

# Helpers for scenarios ------------------------------------------------------
eval_js() {
    # Evaluate a JS expression inside the shell; prints (ok, json-string).
    gdbus call -e -d org.gnome.Shell -o /org/gnome/Shell -m org.gnome.Shell.Eval "$1" \
        | sed -E 's/^\(true, .//; s/.\)$//; s/\\"/"/g; s/\\\\/\\/g'
}
shot() {
    gdbus call -e -d org.gnome.Shell -o /org/gnome/Shell/Screenshot -m org.gnome.Shell.Screenshot.Screenshot false false "$OUT/$1.png" >/dev/null
    echo "screenshot: $OUT/$1.png"
}
shell_errors() {
    grep -nE "klipy|JS ERROR|Unhandled|TypeError|ReferenceError" "$OUT/shell.log" \
        | grep -vE "hotedge|mock-klipy" || true
}
export -f eval_js shot shell_errors

# The shell's UI modules are ES modules; import once and stash them.
eval_js "import('resource:///org/gnome/shell/ui/main.js').then(m => { globalThis.__Main = m; }); 'importing'" >/dev/null
sleep 0.5
export IND="globalThis.__Main.panel.statusArea['$UUID']"

# shellcheck disable=SC1090
source "$SCENARIO"
