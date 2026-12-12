$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$tools = Join-Path $root '.tools'
New-Item -ItemType Directory -Force $tools | Out-Null
foreach ($item in (Get-Content "$PSScriptRoot/tools.json" -Raw | ConvertFrom-Json)) {
    $dir = Join-Path $tools $item.name
    if (!(Test-Path "$dir/.ready")) {
        $zip = "$dir.zip"
        curl.exe -fLsS --retry 2 $item.url -o $zip
        if ($LASTEXITCODE) { throw "Download failed for $dir" }
        $algorithm = if ($item.hash.Length -eq 64) {'SHA256'} else {'SHA512'}
        if ((Get-FileHash $zip -Algorithm $algorithm).Hash -ne $item.hash) { throw "Checksum mismatch for $zip" }
        New-Item -ItemType Directory -Force $dir | Out-Null
        tar.exe -xf $zip -C $dir --strip-components 1
        if ($LASTEXITCODE) { throw "Extraction failed for $zip" }
        New-Item -ItemType File "$dir/.ready" | Out-Null
        Remove-Item -LiteralPath $zip
    }
}
$env:JAVA_HOME = "$tools/jdk"
$env:PATH = "$tools/jdk/bin;$tools/maven/bin;$tools/go/bin;$env:PATH"
$env:GOCACHE = "$tools/go-cache"
$env:GOTOOLCHAIN = 'local'
$env:GOPATH = "$tools/gopath"
