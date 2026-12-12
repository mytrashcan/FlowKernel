param([switch]$Check)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$dir = Join-Path $root '.tools/prometheus'
$version = '3.5.0'
if (!(Test-Path "$dir/promtool.exe") -or !(Test-Path "$dir/prometheus.exe")) {
    New-Item -ItemType Directory -Force $dir | Out-Null
    $zip = "$dir/prometheus.zip"
    curl.exe -fsSL --retry 2 "https://github.com/prometheus/prometheus/releases/download/v$version/prometheus-$version.windows-amd64.zip" -o $zip
    if ($LASTEXITCODE -or (Get-FileHash $zip).Hash -ne 'b3c2607d1e80a277735fd3cde86432eb1b6843897cb82fb04fbf4c7ffb1d1c36') {
        throw 'Prometheus checksum mismatch'
    }
    tar.exe -xf $zip -C $dir --strip-components 1
    if ($LASTEXITCODE) { throw 'Prometheus installation failed' }
    Remove-Item -LiteralPath $zip
}
Push-Location "$root/infra/prometheus"
try {
    & "$dir/promtool.exe" check config prometheus.yml
    if ($LASTEXITCODE) { throw 'Invalid scrape configuration' }
    if (!$Check) {
        if (!(Test-Path "$root/.data/metrics-token")) { throw 'Start the server first' }
        & "$dir/prometheus.exe" --config.file=prometheus.yml --web.listen-address=127.0.0.1:9090 "--storage.tsdb.path=$root/.data/prometheus" --storage.tsdb.retention.time=7d --storage.tsdb.retention.size=512MB
        if ($LASTEXITCODE) { throw 'Prometheus failed' }
    }
} finally { Pop-Location }
