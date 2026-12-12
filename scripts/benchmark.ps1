param([switch]$Baseline)
. "$PSScriptRoot/env.ps1"
. "$PSScriptRoot/db.ps1"
$env:FLOWKERNEL_REPO = $root
$env:FLOWKERNEL_BUILDS = Join-Path $root '.data/builds'
$env:FLOWKERNEL_WORKER = Join-Path $tools 'benchmark-worker.exe'
$workerSource = "$root/worker"
if ($Baseline) {
    $snapshot = Join-Path $tools 'benchmark-baseline'
    New-Item -ItemType Directory -Force $snapshot | Out-Null
    git -C $root archive --format=tar --output="$snapshot/baseline.tar" 7834d16 -- worker/
    if ($LASTEXITCODE) { throw 'Cannot read baseline commit 7834d16' }
    tar.exe -xf "$snapshot/baseline.tar" -C $snapshot
    if ($LASTEXITCODE) { throw 'Cannot extract baseline worker' }
    $workerSource = "$snapshot/worker"
}
Push-Location $workerSource
try {
    go build -o $env:FLOWKERNEL_WORKER .
    if ($LASTEXITCODE) { throw 'Worker compilation failed' }
    mvn.cmd -B -q -f "$root/server/pom.xml" "-Dmaven.repo.local=$tools/m2" "-Dflowkernel.benchmark=true" "-Dtest=WorkerBenchmarkTest" test
    if ($LASTEXITCODE) { throw 'Benchmark failed' }
    Get-Content "$root/server/target/worker-benchmark.csv"
} finally { Pop-Location }
