[CmdletBinding()]
param([string]$Vps = 'root@187.53.133.67', [string]$IdentityFile, [ValidateRange(1,65535)][int]$Port)
$ErrorActionPreference = 'Stop'
$bundle = (Resolve-Path (Join-Path $PSScriptRoot '../../release/everycoll-worker.tgz')).Path
$digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $bundle).Hash.ToLowerInvariant()
$options = @('-T','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=12')
if ($IdentityFile) { $options += @('-o','IdentitiesOnly=yes','-i',(Resolve-Path -LiteralPath $IdentityFile).Path) }
if ($Port) { $options += @('-p',[string]$Port) }
$remote = @'
set -eu
stage=$(mktemp -d /tmp/everycoll-kr.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
cd "$stage"
tr -d '\r' | base64 -d > worker.tgz
echo 'DIGEST  worker.tgz' | sha256sum -c -
tar -xzf worker.tgz
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo -n -- "$@"; fi; }
as_root sh deploy/hostinger/install-vps.sh --youtube-1000
as_root systemctl enable --now everycoll-collect.timer everycoll-kr-chart.timer everycoll-us-chart.timer
for timer in everycoll-kr-chart.timer everycoll-us-chart.timer; do
    as_root systemctl is-enabled "$timer"
    as_root systemctl is-active "$timer"
done
start_status=0
as_root systemctl start everycoll-kr-chart.service everycoll-us-chart.service || start_status=$?
as_root systemctl show everycoll-kr-chart.service everycoll-us-chart.service -p Id -p Result -p ExecMainStatus
as_root systemctl list-timers --all everycoll-kr-chart.timer everycoll-us-chart.timer --no-pager
as_root journalctl -u everycoll-us-chart.service -n 10 --no-pager -o cat
exit "$start_status"
'@
$script64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($remote.Replace('DIGEST',$digest).Replace("`r",'')))
# Keep the input stream available for the release when running the script.
$command = 'p=$(mktemp /tmp/everycoll-kr-ssh.XXXXXXXX) && echo ' + $script64 + ' | base64 -d > $p && sh $p; rc=$?; rm -f -- $p; exit $rc'
[Convert]::ToBase64String([IO.File]::ReadAllBytes($bundle)) | ssh.exe @options -- $Vps $command
if ($LASTEXITCODE -ne 0) { throw 'Hostinger deployment or service verification failed.' }
