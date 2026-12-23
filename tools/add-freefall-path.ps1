$ErrorActionPreference = 'Stop'
$dir = 'C:\Program Files\Freefall'
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$parts = $userPath -split ';' | Where-Object { $_ }
if ($parts -contains $dir) {
    Write-Output 'already in user PATH'
} else {
    $new = ($parts + $dir) -join ';'
    [Environment]::SetEnvironmentVariable('Path', $new, 'User')
    Write-Output 'added to user PATH'
}
# process-local check for the current shell
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
Get-Command freefall | Select-Object -ExpandProperty Source