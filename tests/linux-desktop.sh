#!/usr/bin/env bash
# Run from the repository root after cargo build. No account or browser interaction.
set -euo pipefail
umask 077
sandbox=$(mktemp -d)
cleanup() {
    # The desktop portal unmounts its FUSE document directory asynchronously.
    # Never descend into that mount, even on timeout.
    for _ in {1..100}; do
        if ! mountpoint -q "$sandbox/run/doc"; then
            rm -rf --one-file-system -- "$sandbox"
            return
        fi
        sleep 0.1
    done
    echo "Desktop portal did not release the temporary mount" >&2
    return 1
}
trap cleanup EXIT
export CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}" RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}"
export HOME="$sandbox" XDG_RUNTIME_DIR="$sandbox/run" XDG_DATA_HOME="$sandbox/data"
export XDG_CONFIG_HOME="$sandbox/config" XDG_CACHE_HOME="$sandbox/cache"
unset GNOME_KEYRING_CONTROL THINKANDWIN_MARKET_TOKEN THINKANDWIN_APP_KEY THINKANDWIN_APP_SECRET
mkdir -p "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME"
xvfb-run -a dbus-run-session -- bash -eu -o pipefail <<'DESKTOP'
printf 'disposable-test' | gnome-keyring-daemon --unlock --components=secrets >/dev/null
gnome-keyring-daemon --start --components=secrets >/dev/null
timeout 90 cargo test --locked --offline --manifest-path src-tauri/Cargo.toml \
    -- --ignored --exact linux::tests::secret_service_round_trip
src-tauri/target/debug/thinkandwin &
app=$!
trap 'kill "$app" 2>/dev/null || true; wait "$app" 2>/dev/null || true' EXIT
timeout 30 xdotool search --sync --onlyvisible --name '^thinkandwin$' >/dev/null
sleep 2
kill -0 "$app"
DESKTOP
