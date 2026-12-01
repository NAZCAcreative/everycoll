$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$archive = [IO.Path]::GetTempFileName()
try {
    tar.exe -czf $archive -C $root worker dashboard/keywords.mjs dashboard/recommendations.mjs dashboard/collected-keywords.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Could not package the collector.' }
    $digest = (Get-FileHash -Algorithm SHA256 $archive).Hash.ToLowerInvariant()
    $remote = @'
set -eu
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
tr -d '\r' | base64 -d > "$stage/worker.tgz"
cd "$stage"
echo 'HASH  worker.tgz' | sha256sum -c -
tar -xzf worker.tgz
ln -s /opt/everycoll/current/node_modules node_modules
chmod 755 "$stage"
runuser -u everycoll -- env EVERYCOLL_PLATFORMS=youtube EVERYCOLL_YOUTUBE_LIMIT=100 EVERYCOLL_LIMIT=100 EVERYCOLL_COUNTRIES=KR,TH,VN,US,PH,JP,LK,RU,IN,ID EVERYCOLL_DISPLAY_SOURCES= /opt/everycoll-node/bin/node --env-file=/etc/everycoll/collector.env worker/cli.mjs run
'@
    # Pass the shell program separately from the archive on standard input.
    $commandBytes = [Text.Encoding]::UTF8.GetBytes($remote.Replace('HASH', $digest).Replace("`r", ''))
    # A shell variable avoids an embedded quoted argument in Windows PowerShell 5.1.
    $script64 = [Convert]::ToBase64String($commandBytes)
    $command = 'f=$(mktemp); echo ' + $script64 + ' | base64 -d > $f; sh $f; result=$?; rm -f $f; exit $result'
    [Convert]::ToBase64String([IO.File]::ReadAllBytes($archive)) |
        ssh.exe -T -o StrictHostKeyChecking=yes root@187.53.133.67 $command
    if ($LASTEXITCODE -ne 0) { throw 'Check the country results printed above.' }
} finally {
    Remove-Item -LiteralPath $archive
}
