param(
  [string]$MsysRoot = "C:\tmp\msys64",
  [string]$Destination = (Join-Path $PSScriptRoot "..\backend\dist\runtime\tesseract")
)
$ErrorActionPreference = "Stop"
$Destination = [System.IO.Path]::GetFullPath($Destination)
function Get-Sha256Hex([string]$LiteralPath) {
  $stream = [System.IO.File]::OpenRead($LiteralPath)
  $sha256 = [System.Security.Cryptography.SHA256]::Create()
  try {
    $hash = $sha256.ComputeHash($stream)
    return ([System.BitConverter]::ToString($hash).Replace("-", "").ToLowerInvariant())
  }
  finally {
    $sha256.Dispose()
    $stream.Dispose()
  }
}
$ucrt = Join-Path $MsysRoot "ucrt64"
$bash = Join-Path $MsysRoot "usr\bin\bash.exe"
$exe = Join-Path $ucrt "bin\tesseract.exe"
if (-not (Test-Path $exe) -or -not (Test-Path $bash)) { throw "MSYS2 UCRT64 Tesseract is missing at $MsysRoot" }
$version = (& $exe --version 2>&1 | Select-Object -First 1).ToString().Trim()
if ($version -ne "tesseract 5.5.2") { throw "Expected tesseract 5.5.2, got $version" }
if (Test-Path $Destination) { Remove-Item -LiteralPath $Destination -Recurse -Force }
$bin = New-Item -ItemType Directory -Force -Path (Join-Path $Destination "bin")
$data = New-Item -ItemType Directory -Force -Path (Join-Path $Destination "tessdata")
$licenses = New-Item -ItemType Directory -Force -Path (Join-Path $Destination "licenses")
Copy-Item -LiteralPath $exe -Destination $bin.FullName
$dependencyLines = & $bash -lc "ldd /ucrt64/bin/tesseract.exe | awk '/=> \/ucrt64\/bin\// {print `$3}' | sort -u"
foreach ($unixPath in $dependencyLines) { $name = Split-Path $unixPath -Leaf; Copy-Item -LiteralPath (Join-Path $ucrt "bin\$name") -Destination $bin.FullName }
foreach ($lang in @("eng", "jpn", "jpn_vert")) { Copy-Item -LiteralPath (Join-Path $ucrt "share\tessdata\$lang.traineddata") -Destination $data.FullName }
Copy-Item -Path (Join-Path $ucrt "share\licenses\*") -Destination $licenses.FullName -Recurse -Force
$packageList = & $bash -lc "pacman -Q | grep '^mingw-w64-ucrt-x86_64-'"
Set-Content -LiteralPath (Join-Path $Destination "THIRD_PARTY_PACKAGES.txt") -Value $packageList -Encoding utf8
$files = Get-ChildItem -LiteralPath $Destination -Recurse -File | Sort-Object FullName | ForEach-Object { [ordered]@{ path = $_.FullName.Substring($Destination.Length + 1).Replace('\','/'); size = $_.Length; sha256 = Get-Sha256Hex $_.FullName } }
$manifest = [ordered]@{ generatedAt = (Get-Date).ToUniversalTime().ToString("o"); platform = "windows-x64-ucrt"; engine = $version; files = @($files) }
$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Destination "manifest.json") -Encoding utf8
$env:PATH = "$($bin.FullName);$env:PATH"; $env:TESSDATA_PREFIX = $Destination
& (Join-Path $bin.FullName "tesseract.exe") --list-langs | Out-String | ForEach-Object { if ($_ -notmatch 'eng' -or $_ -notmatch 'jpn' -or $_ -notmatch 'jpn_vert') { throw "Required languages are missing" } }
Write-Output "Staged $version at $Destination"
