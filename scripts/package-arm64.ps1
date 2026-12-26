param([string]$OutDir)
. "$PSScriptRoot/env.ps1"
if (!$OutDir) { $OutDir = "$tools/releases" }
$dest = (New-Item -ItemType Directory -Force $OutDir).FullName
Push-Location $root
try {
    if ((git branch --show-current) -ne 'main' -or (git status --porcelain)) { throw 'Use a clean main checkout' }
    $revision = git rev-parse HEAD
    & "$PSScriptRoot/dev.ps1"
    if ((git status --porcelain) -or (git rev-parse HEAD) -ne $revision) { throw 'Checkout changed during build' }
    $name = 'flowkernel-0.34.0'
    $parent = "$tools/release-$([guid]::NewGuid().ToString('N'))"
    $stage = "$parent/$name"
    New-Item -ItemType Directory "$stage/image" | Out-Null
    Copy-Item LICENSE "$stage/LICENSE"
    foreach ($item in 'compose.yaml','compose.workers.yaml','init-db.sh','init.sh','start.sh','backup.sh','verify-backup.py','check-cutover.py','DEPLOY.md','image/Dockerfile','image/.dockerignore') {
        Copy-Item -LiteralPath "infra/arm64/$item" "$stage/$item"
    }
    foreach ($item in (git ls-files infra/prometheus infra/grafana)) {
        $file = "$stage/"+$item.Substring(6)
        New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
        Copy-Item -LiteralPath $item $file
    }
    foreach ($file in Get-ChildItem $stage -Recurse -Force -File) {
        $content = [IO.File]::ReadAllText($file.FullName).Replace("`r`n","`n")
        if ($file.FullName -like '*.yml' -or $file.Name -eq 'prometheus.yaml') { $content = $content.Replace('../../.data/metrics-token','/run/flowkernel-token').Replace('127.0.0.1:8787','app:8787').Replace('http://127.0.0.1:9090','http://prometheus:9090') }
        [IO.File]::WriteAllText($file.FullName,$content)
    }
    [IO.File]::WriteAllText("$stage/REVISION","$revision`n")
    Copy-Item server/target/server-0.34.0.jar "$stage/image/server.jar"
    git bundle create "$stage/image/source.bundle" refs/heads/main
    if ($LASTEXITCODE) { throw 'Bundle creation failed' }
    git bundle verify "$stage/image/source.bundle"
    if ($LASTEXITCODE) { throw 'Invalid bundle' }
    $old = $env:GOOS,$env:GOARCH,$env:CGO_ENABLED
    # Build the exact tree served by the snapshot RPC, including its line endings.
    $source = New-Item -ItemType Directory "$parent/worker-source"
    git archive --format=tar "--output=$parent/worker.tar" "${revision}:worker"
    if ($LASTEXITCODE) { throw 'Worker snapshot failed' }
    tar.exe -xf "$parent/worker.tar" -C $source.FullName
    if ($LASTEXITCODE) { throw 'Worker snapshot extraction failed' }
    Push-Location $source.FullName
    try {
        $env:GOOS='linux'
        $env:GOARCH='arm64'
        $env:CGO_ENABLED='0'
        go build -mod=readonly -trimpath -buildvcs=false -o "$stage/image/worker-linux-arm64" .
        if ($LASTEXITCODE) { throw 'ARM64 build failed' }
    } finally {
        $env:GOOS,$env:GOARCH,$env:CGO_ENABLED = $old
        Pop-Location
    }
    $lines = foreach ($file in Get-ChildItem $stage -Recurse -File -Force | Sort-Object FullName) {
        $path = [IO.Path]::GetRelativePath($stage,$file.FullName).Replace('\','/')
        (Get-FileHash $file.FullName).Hash.ToLowerInvariant() + '  ' + $path
    }
    [IO.File]::WriteAllText("$stage/SHA256SUMS",($lines -join "`n")+"`n")
    $archive = 'FlowKernel-0.34.0-linux-arm64.tar.gz'
    tar.exe -czf "$dest/$archive" -C $parent $name
    if ($LASTEXITCODE) { throw 'Archive failed' }
    $hash = (Get-FileHash "$dest/$archive").Hash.ToLowerInvariant()
    [IO.File]::WriteAllText("$dest/$archive.sha256","$hash  $archive`n")
    Copy-Item "$stage/DEPLOY.md" $dest -Force
    Write-Host "Packaged $revision in $dest/$archive"
} finally { Pop-Location }
