#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
    echo 'Run this installer with sudo.' >&2
    exit 1
fi
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != '--youtube-1000' ]; }; then
    echo 'Usage: sh install-vps.sh [--youtube-1000]' >&2
    exit 1
fi
export PATH=/opt/everycoll-node/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
if ! command -v npm >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
    echo 'Install Node.js 22+ and npm in the service PATH first. See docs/hostinger.md.' >&2
    exit 1
fi
src=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
root=/opt/everycoll
if [ -e "$root/current" ] && [ ! -L "$root/current" ]; then
    echo "$root/current is an existing directory or file. Select a separate install path." >&2
    exit 1
fi
install -d -m 0755 "$root/releases"
release=$(mktemp -d "$root/releases/$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
chmod 0755 "$release"
install -m 0644 "$src/package.json" "$src/package-lock.json" "$release/"
install -d -m 0755 "$release/worker"
install -m 0644 "$src"/worker/*.mjs "$release/worker/"
install -d -m 0755 "$release/dashboard"
for module in keywords recommendations collected-keywords keyword-score categories archive-date; do
    install -m 0644 "$src/dashboard/$module.mjs" "$release/dashboard/"
done
(cd "$release" && npm ci --omit=dev --ignore-scripts --no-fund --no-audit && node worker/cli.mjs plan >/dev/null)

getent group everycoll >/dev/null || groupadd --system everycoll
id everycoll >/dev/null 2>&1 || useradd --system --gid everycoll --no-create-home --shell /usr/sbin/nologin everycoll
install -d -o root -g everycoll -m 0750 /etc/everycoll
if [ ! -e /etc/everycoll/collector.env ]; then
    install -o root -g everycoll -m 0640 "$src/.env.example" /etc/everycoll/collector.env
fi
if [ "${1:-}" = '--youtube-1000' ]; then
    settings=/etc/everycoll/collector.env
    pending=$(mktemp /etc/everycoll/.collector.env.XXXXXX)
    trap 'rm -f -- "$pending"' EXIT
    # Keep all existing credentials and platform-specific settings. Publish
    # the new limit in one rename so systemd never reads a partial file.
    awk '!/^[[:space:]]*EVERYCOLL_YOUTUBE_LIMIT[[:space:]]*=/' "$settings" > "$pending"
    printf '%s\n' 'EVERYCOLL_YOUTUBE_LIMIT=1000' >> "$pending"
    chown root:everycoll "$pending"
    chmod 0640 "$pending"
    mv -f -- "$pending" "$settings"
fi
install -m 0644 "$src/deploy/hostinger/everycoll-collect.service" "$src/deploy/hostinger/everycoll-collect.timer" /etc/systemd/system/
install -m 0644 "$src/deploy/hostinger/everycoll-discovery.service" "$src/deploy/hostinger/everycoll-discovery.timer" /etc/systemd/system/
install -m 0644 "$src/deploy/hostinger/everycoll-kr-chart.service" "$src/deploy/hostinger/everycoll-kr-chart.timer" /etc/systemd/system/
install -m 0644 "$src/deploy/hostinger/everycoll-retry.service" "$src/deploy/hostinger/everycoll-retry.timer" /etc/systemd/system/
install -m 0644 "$src/deploy/hostinger/everycoll-us-chart.service" "$src/deploy/hostinger/everycoll-us-chart.timer" /etc/systemd/system/
next="$root/.next-$(basename "$release")"
ln -s "$release" "$next"
mv -Tf "$next" "$root/current"
systemctl daemon-reload
set -- everycoll-collect.timer everycoll-discovery.timer everycoll-kr-chart.timer everycoll-us-chart.timer everycoll-retry.timer
systemctl enable --now "$@"
for timer in "$@"; do
    if ! systemctl is-enabled --quiet "$timer" || ! systemctl is-active --quiet "$timer"; then
        echo "Timer activation failed: $timer" >&2
        exit 1
    fi
done
echo "Installed $release. All five timers are enabled and active."
