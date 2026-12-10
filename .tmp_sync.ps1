$ErrorActionPreference = 'Stop'
$port = 'E:\DnD\dist\DnD-Table-0.2.0-portable'
Copy-Item 'E:\DnD\target\release\dnd-desktop.exe' "$port\DnD Table.exe" -Force
Copy-Item 'E:\DnD\target\release\WebView2Loader.dll' "$port\WebView2Loader.dll" -Force -ErrorAction SilentlyContinue
Copy-Item 'E:\DnD\renderer\*' "$port\renderer\" -Recurse -Force
Compress-Archive -Path (Get-ChildItem $port | Where-Object { $_.Name -ne 'data' }) -DestinationPath 'E:\DnD\dist\DnD-Table-0.2.0-portable.zip' -Force
$zip = [System.IO.Compression.ZipFile]::OpenRead('E:\DnD\dist\DnD-Table-0.2.0-portable.zip')
Write-Output ("files: " + $zip.Entries.Count)
$zip.Dispose()
Write-Output 'SYNC_OK'