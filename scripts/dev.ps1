param([switch]$Run)
. "$PSScriptRoot/env.ps1"
. "$PSScriptRoot/db.ps1"
$env:FLOWKERNEL_REPO = $root
$env:FLOWKERNEL_BUILDS = Join-Path $root '.data/builds'
$env:FLOWKERNEL_WORKER = Join-Path $tools 'worker.exe'
Push-Location "$root/frontend"
try {
    npm.cmd ci --no-fund --no-audit --ignore-scripts
    if ($LASTEXITCODE) { throw 'Frontend installation failed' }
    npm.cmd run build
    if ($LASTEXITCODE) { throw 'Frontend build failed' }
} finally { Pop-Location }
Push-Location "$root/worker"
try {
    go test ./...
    if ($LASTEXITCODE) { throw 'Worker tests failed' }
    go build -o $env:FLOWKERNEL_WORKER .
    if ($LASTEXITCODE) { throw 'Worker build failed' }
    mvn.cmd -B -q -f "$root/server/pom.xml" "-Dmaven.repo.local=$tools/m2" clean verify
    if ($LASTEXITCODE) { throw 'Server verification failed' }
    if ($Run) {
        $jar = "$tools/flowkernel.jar"
        Copy-Item "$root/server/target/server-0.6.0-SNAPSHOT.jar" $jar -Force
        Copy-Item $env:FLOWKERNEL_WORKER "$tools/active-worker.exe" -Force
        $env:FLOWKERNEL_WORKER = "$tools/active-worker.exe"
        $env:FLOWKERNEL_TOKEN = [guid]::NewGuid().ToString('N')
        java -jar $jar --flowkernel.local-workers=true
        if ($LASTEXITCODE) { throw 'Server exited with an error' }
    }
} finally { Pop-Location }
