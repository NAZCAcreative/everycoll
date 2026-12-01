$ErrorActionPreference = 'Stop'
$countries = 'KR,TH,VN,US,PH,JP,LK,RU,IN,ID'
$settings = '/etc/everycoll/collector.env'
$apply = "set -e; grep -q '^EVERYCOLL_COUNTRIES=' $settings; sed -i 's/^EVERYCOLL_COUNTRIES=.*/EVERYCOLL_COUNTRIES=$countries/' $settings; grep -Fx 'EVERYCOLL_COUNTRIES=$countries' $settings; systemctl start everycoll-collect.service"
Write-Host 'Enter your Hostinger VPS password when prompted. Typing is hidden.'
$http = Join-Path $PSScriptRoot '../../worker/http.mjs'
$content = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path $http).Path))
$digest = (Get-FileHash -Algorithm SHA256 $http).Hash.ToLowerInvariant()
$stage = '/opt/everycoll/current/worker/http.pending.mjs'
$update = "set -e; tr -d '\r' | base64 -d > $stage; echo '$digest  $stage' | sha256sum -c -; /opt/everycoll-node/bin/node --check $stage; chmod 644 $stage; mv -f $stage /opt/everycoll/current/worker/http.mjs; systemctl reset-failed everycoll-collect.service; "
$content | ssh.exe -T -o StrictHostKeyChecking=yes root@187.53.133.67 ($update + $apply)
if ($LASTEXITCODE -ne 0) { throw 'VPS setup or collection failed.' }
Write-Host 'Collection command finished.'
