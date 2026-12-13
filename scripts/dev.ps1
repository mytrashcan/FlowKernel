param([switch]$Run)
. "$PSScriptRoot/env.ps1"
. "$PSScriptRoot/db.ps1"
$env:FLOWKERNEL_REPO = $root
if (!$env:FLOWKERNEL_SOURCES -and (Test-Path "$root/.data/sources.json")) {
    $env:FLOWKERNEL_SOURCES = "$root/.data/sources.json"
}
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
        Copy-Item "$root/server/target/server-0.17.0-SNAPSHOT.jar" $jar -Force
        Copy-Item $env:FLOWKERNEL_WORKER "$tools/active-worker.exe" -Force
        $env:FLOWKERNEL_WORKER = "$tools/active-worker.exe"
        $env:FLOWKERNEL_TOKEN = [guid]::NewGuid().ToString('N')
        $master = Join-Path $root '.data/master-key'
        if (!$env:FLOWKERNEL_MASTER_KEY) {
            if (!(Test-Path -LiteralPath $master)) {
                [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)) | Set-Content -LiteralPath $master -Encoding ascii
            }
            $env:FLOWKERNEL_MASTER_KEY = (Get-Content -LiteralPath $master -Raw).Trim()
            $localMaster = $true
        }
        $metrics = Join-Path $root '.data/metrics-token'
        if (!(Test-Path -LiteralPath $metrics)) {
            [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)) | Set-Content -LiteralPath $metrics -Encoding ascii
        }
        $env:FLOWKERNEL_METRICS_TOKEN = (Get-Content -LiteralPath $metrics -Raw).Trim()
        $bootstrap = Join-Path $root '.data/admin-password.txt'
        if (!(Test-Path -LiteralPath $bootstrap)) {
            [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24)) | Set-Content -LiteralPath $bootstrap -Encoding ascii
        }
        $env:FLOWKERNEL_ADMIN_PASSWORD = (Get-Content -LiteralPath $bootstrap -Raw).Trim()
        try {
            java -jar $jar --flowkernel.local-workers=true
        } finally {
            if ($localMaster) { Remove-Item Env:FLOWKERNEL_MASTER_KEY -ErrorAction SilentlyContinue }
            Remove-Item Env:FLOWKERNEL_ADMIN_PASSWORD -ErrorAction SilentlyContinue
            Remove-Item Env:FLOWKERNEL_TOKEN -ErrorAction SilentlyContinue
            Remove-Item Env:FLOWKERNEL_METRICS_TOKEN -ErrorAction SilentlyContinue
        }
        if ($LASTEXITCODE) { throw 'Server exited with an error' }
    }
} finally { Pop-Location }
