param([string]$ArchiveDate, [switch]$DailyReview, [switch]$Discovery, [ValidatePattern('^[A-Z]{2}$')][string]$Country,
    [ValidatePattern('^[a-z]{1,24}$')][string]$Topic)
$ErrorActionPreference = 'Stop'
$dateLiteral = 'null'
if ($ArchiveDate) {
    $parsed = [datetime]::ParseExact($ArchiveDate, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
    $dateLiteral = "'" + $parsed.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture) + "'"
}
$storage = Join-Path $PSScriptRoot 'data'
$tokenPath = Join-Path $env:LOCALAPPDATA 'everycoll-supabase-token.txt'
$secureToken = ConvertTo-SecureString (Get-Content -Raw -LiteralPath $tokenPath).Trim()
$token = (New-Object Net.NetworkCredential('', $secureToken)).Password
if (!$Discovery -and !$DailyReview -and (!$Topic -or $Topic -eq 'all')) {
    [void][IO.Directory]::CreateDirectory($storage)
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = (Get-Command node.exe).Source
    $start.Arguments = '"' + (Join-Path $PSScriptRoot 'refresh-rankings.mjs') + '"'
    if ($Topic -eq 'all') {
        if (!$Country) { throw 'Missing country.' }
        $start.Arguments += ' --topics ' + $Country
    }
    if ($ArchiveDate) { $start.Arguments += ' ' + $ArchiveDate }
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $process = [Diagnostics.Process]::Start($start)
    try {
        $process.StandardInput.WriteLine($token)
        $process.StandardInput.Close()
        $process.WaitForExit()
        if ($process.ExitCode) { throw 'Could not refresh the chart archive.' }
    } finally { $process.Dispose() }
    return
}
$file = if ($Discovery) { 'discovery.sql' } elseif ($DailyReview) { 'daily-review.sql' } else { 'topic-rankings.sql' }
$query = [IO.File]::ReadAllText((Join-Path $PSScriptRoot $file), [Text.Encoding]::UTF8)
$query = $query.Replace('$1::date', $dateLiteral + '::date')
if ($Topic -and !$DailyReview) {
    if (!$Country) { throw 'Missing country.' }
    $query = $query.Replace('$2::text', "'" + $Country + "'::text").Replace('$3::text', "'" + $Topic + "'::text").Replace('$4::boolean','false::boolean')
    $query = $query.Replace('$5::text','null::text')
}
$body = [Text.Encoding]::UTF8.GetBytes((@{query=$query} | ConvertTo-Json -Compress))
$response = Invoke-WebRequest -UseBasicParsing -Method Post -TimeoutSec 40 -ErrorAction Stop -Uri 'https://api.supabase.com/v1/projects/woajelcxewisysfugeie/database/query' -Headers @{Authorization=('Bearer '+$token)} -ContentType 'application/json; charset=utf-8' -Body $body
$rows = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray()))
$json = $rows[0].snapshot
function Save-Snapshot([string]$Name) {
    [void][IO.Directory]::CreateDirectory($storage)
    $target = Join-Path $storage $Name
    $temp = Join-Path $storage ([IO.Path]::GetRandomFileName())
    try {
        [IO.File]::WriteAllText($temp, $json, (New-Object Text.UTF8Encoding($false)))
        if ([IO.File]::Exists($target)) {
            $backup = Join-Path $storage ([IO.Path]::GetRandomFileName())
            [IO.File]::Replace($temp, $target, $backup)
            [IO.File]::Delete($backup)
        } else { [IO.File]::Move($temp, $target) }
    } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}
if ($Discovery -or $DailyReview) {
    if ($DailyReview -and !$ArchiveDate -and (ConvertFrom-Json $json).day) { Save-Snapshot 'daily-review.json' }
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    [Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
    return
}
if ($Topic) {
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    [Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
    return
}
