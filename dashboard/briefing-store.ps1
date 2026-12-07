param([ValidateSet('briefing','account','admin','collection','activity')][string]$Store='briefing')
$ErrorActionPreference = 'Stop'
try {
    # User inputs travel over stdin and are decoded as JSON inside fixed read/write calls.
    $encoded = [Console]::In.ReadToEnd().Trim()
    $maxEncoded = if ($Store -eq 'account') { 360000 } else { 12000 }
    if ($encoded.Length -gt $maxEncoded -or $encoded -cnotmatch '^[A-Za-z0-9+/]+={0,2}$') { throw 'Invalid payload' }
    $operation = if ($Store -eq 'account') { "everycoll.account_access(p->>'action',p->>'handle',p->'settings')" }
    elseif ($Store -eq 'admin') { "everycoll.admin_access(p->>'action',p->>'handle',p->'settings')" }
    elseif ($Store -eq 'collection') { "everycoll.collection_access(p->>'action',p->>'handle',p->'settings')" }
    elseif ($Store -eq 'activity') { "everycoll.activity_access(p->>'action',p->>'handle',p->'settings')" } else {
        "case when p->>'action'='preview' then everycoll.briefing_preview(p#>>'{settings,country}',p#>>'{settings,topic}',(p#>>'{settings,date}')::date) else everycoll.automatic_briefing(p->>'action',p->>'handle',p->'settings') end"
    }
    $sql = "with input as (select convert_from(decode('$encoded','base64'),'UTF8')::jsonb as p) select $operation as result from input"
    $tokenPath = Join-Path $env:LOCALAPPDATA 'everycoll-supabase-token.txt'
    $protected = ConvertTo-SecureString (Get-Content -Raw -LiteralPath $tokenPath).Trim()
    $headers = @{Authorization='Bearer ' + (New-Object Net.NetworkCredential('', $protected)).Password}
    $body = [Text.Encoding]::UTF8.GetBytes((@{query=$sql} | ConvertTo-Json -Compress))
    $response = Invoke-WebRequest -UseBasicParsing -Method Post -TimeoutSec 18 -ErrorAction Stop -Uri 'https://api.supabase.com/v1/projects/woajelcxewisysfugeie/database/query' -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $body
    $records = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray()))
    $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $records[0].result -Depth 20 -Compress))
    [Console]::OpenStandardOutput().Write($bytes,0,$bytes.Length)
} catch {
    [Console]::Error.WriteLine('Briefing subscription storage unavailable.')
    exit 1
}
