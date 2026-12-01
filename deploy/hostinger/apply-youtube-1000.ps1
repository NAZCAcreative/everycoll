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
sh deploy/hostinger/install-vps.sh --youtube-1000
test -f /opt/everycoll/current/worker/youtube-chart.mjs
test -f /opt/everycoll/current/worker/youtube-topics.mjs
test -f /opt/everycoll/current/worker/automatic-briefings.mjs
test -f /opt/everycoll/current/dashboard/keyword-score.mjs
grep -Fx 'EVERYCOLL_YOUTUBE_LIMIT=1000' /etc/everycoll/collector.env
cd /opt/everycoll/current
/opt/everycoll-node/bin/node --env-file=/etc/everycoll/collector.env --input-type=module -e 'import {configuration} from "./worker/config.mjs"; import {topicKeywordLimit} from "./worker/youtube-topics.mjs"; const jobs=configuration(process.env).jobs; const countries=jobs.filter(j=>j.source==="most_popular").length; const lists=jobs.filter(j=>j.source==="category_top" && j.limit===20).length; const local=jobs.filter(j=>j.params.localChannelSearch); const searches=local.length+local.filter(j=>j.key==="travel").length; if (countries!==10 || lists!==countries*20 || searches!==45 || topicKeywordLimit!==100) process.exit(1); console.log("category_lists="+lists+" regular_searches="+searches+" keywords_per_category="+topicKeywordLimit);'
systemctl enable --now everycoll-collect.timer
systemctl enable --now everycoll-discovery.timer
systemctl start everycoll-discovery.service
systemctl is-active everycoll-discovery.timer
systemctl show everycoll-discovery.service -p Result
systemctl reset-failed everycoll-collect.service
started=$(date -u '+%Y-%m-%d %H:%M:%S UTC')
systemctl start everycoll-collect.service
systemctl is-active everycoll-collect.timer
systemctl show everycoll-collect.service -p Result
journalctl -u everycoll-collect.service --since "$started" --no-pager -o cat > "$stage/worker.log"
grep '"status":"briefings_prepared"' "$stage/worker.log"
grep '"status":"finished"' "$stage/worker.log"
systemctl list-timers --all everycoll-collect.timer everycoll-discovery.timer --no-pager
'@
$scriptBytes = [Text.Encoding]::UTF8.GetBytes($remote.Replace('DIGEST', $digest).Replace("`r", ''))
$script64 = [Convert]::ToBase64String($scriptBytes)
$command = 'script=$(mktemp); echo ' + $script64 + ' | base64 -d > "$script"; sh "$script"; result=$?; rm -f "$script"; exit "$result"'
Write-Host 'Enter the Hostinger VPS SSH password if prompted. Typing is hidden.'
[Convert]::ToBase64String([IO.File]::ReadAllBytes($bundle)) |
    ssh.exe -T -o StrictHostKeyChecking=yes -- $Vps $command
if ($LASTEXITCODE -ne 0) { throw 'VPS deployment failed. See the SSH or service error above.' }
Write-Host 'Daily timer enabled. National target 1000 per market; up to 20 evidenced entries per field; focused travel in KR, JP, IN, TH, ID.'
