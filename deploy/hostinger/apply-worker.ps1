# Installs the collector bundle on the VPS without starting a collection.
# The timers pick the new release up at their next scheduled run.
[CmdletBinding()]
param([string]$Vps = 'root@187.53.133.67')
$ErrorActionPreference = 'Stop'
$bundle = (Resolve-Path (Join-Path $PSScriptRoot '../../release/everycoll-worker.tgz')).Path
$digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $bundle).Hash.ToLowerInvariant()
$remote = @'
set -eu
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
cd "$stage"
tr -d '\r' | base64 -d > release.tgz
echo 'DIGEST  release.tgz' | sha256sum -c -
tar -xzf release.tgz
sh deploy/hostinger/install-vps.sh
cd /opt/everycoll/current
grep -q 'pausedCountries' worker/cli.mjs worker/discovery-cli.mjs worker/kr-chart-cli.mjs
grep -q 'retryRequest' worker/cli.mjs
echo '--- collector check'
runuser -u everycoll -- /opt/everycoll-node/bin/node --env-file=/etc/everycoll/collector.env worker/cli.mjs check | tail -n 2
echo '--- timers'
systemctl list-timers --all 'everycoll-*' --no-pager
'@
$scriptBytes = [Text.Encoding]::UTF8.GetBytes($remote.Replace('DIGEST', $digest).Replace("`r", ''))
$script64 = [Convert]::ToBase64String($scriptBytes)
$command = 'script=$(mktemp); echo ' + $script64 + ' | base64 -d > "$script"; sh "$script"; result=$?; rm -f "$script"; exit "$result"'
Write-Host 'Enter the Hostinger VPS SSH password if prompted. Typing is hidden.'
[Convert]::ToBase64String([IO.File]::ReadAllBytes($bundle)) |
    ssh.exe -T -o StrictHostKeyChecking=yes -- $Vps $command
if ($LASTEXITCODE -ne 0) { throw 'VPS deployment failed. See the SSH or service error above.' }
Write-Host 'Collector installed. Paused countries are skipped and re-run requests are checked every ten minutes.'
