$src = 'E:\DnD\dist\DnD-Table-1.0.0-portable'
$zip = 'E:\DnD\dist\DnD-Table-1.0.0-portable.zip'
if (Test-Path $zip) { Remove-Item $zip }
# data/ (пользовательские кампании) в архив не попасть.
$items = Get-ChildItem -Path $src | Where-Object { $_.Name -ne 'data' }
Compress-Archive -Path $items.FullName -DestinationPath $zip -CompressionLevel Optimal
Write-Output ("zip bytes: " + (Get-Item $zip).Length)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$z = [System.IO.Compression.ZipFile]::OpenRead($zip)
$bad = $z.Entries | Where-Object { $_.FullName -like 'data/*' }
Write-Output ("data entries: " + @($bad).Count + "; total: " + @($z.Entries).Count)
$z.Dispose()