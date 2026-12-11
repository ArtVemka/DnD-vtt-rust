$dir = 'E:\DnD\dist\DnD-Table-0.2.0-portable'
Copy-Item 'E:\DnD\target\release\dnd-desktop.exe' "$dir\DnD Table.exe" -Force
Copy-Item 'E:\DnD\renderer\*' "$dir\renderer\" -Recurse -Force
$zip = 'E:\DnD\dist\DnD-Table-0.2.0-portable.zip'
if (Test-Path $zip) { Remove-Item $zip -Force }
$items = Get-ChildItem $dir -Exclude 'data'
Compress-Archive -Path $items.FullName -DestinationPath $zip
$exe = Get-Item "$dir\DnD Table.exe"
Write-Output ("EXE " + $exe.Length + " " + $exe.LastWriteTime)
Write-Output ("ZIP " + (Get-Item $zip).Length)
