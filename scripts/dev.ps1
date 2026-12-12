param([switch]$Run)
. "$PSScriptRoot/env.ps1"
. "$PSScriptRoot/db.ps1"
$env:FLOWKERNEL_WORKER = Join-Path $tools 'worker.exe'
Push-Location "$root/worker"
try {
    go test ./...
    if ($LASTEXITCODE) { throw 'Worker tests failed' }
    go build -o $env:FLOWKERNEL_WORKER .
    if ($LASTEXITCODE) { throw 'Worker build failed' }
    mvn.cmd -B -q -f "$root/server/pom.xml" "-Dmaven.repo.local=$tools/m2" clean verify
    if ($LASTEXITCODE) { throw 'Server verification failed' }
    if ($Run) { java -jar "$root/server/target/server-0.2.0-SNAPSHOT.jar" }
} finally { Pop-Location }
