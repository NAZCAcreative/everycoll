param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Seal', 'Open')]
    [string] $Operation
)

$ErrorActionPreference = 'Stop'
try {
    Add-Type -AssemblyName System.Security
    $data = [Console]::In.ReadToEnd().Trim()
    $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
    if ($Operation -eq 'Seal') {
        $plain = [Text.Encoding]::UTF8.GetBytes($data)
        $encrypted = [Security.Cryptography.ProtectedData]::Protect($plain, $null, $scope)
        [Console]::Out.Write([Convert]::ToBase64String($encrypted))
    } else {
        $encrypted = [Convert]::FromBase64String($data)
        $plain = [Security.Cryptography.ProtectedData]::Unprotect($encrypted, $null, $scope)
        [Console]::Out.Write([Text.Encoding]::UTF8.GetString($plain))
    }
} catch {
    [Console]::Error.WriteLine('Windows data protection failed.')
    exit 1
}
