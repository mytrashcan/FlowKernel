$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$dir=Join-Path $root '.tools/grafana'
$archive=Join-Path $root '.tools/grafana.tar.gz'
if (!(Test-Path "$dir/.ready")) {
    New-Item -ItemType Directory -Force $dir | Out-Null
    if (!(Test-Path $archive)) {
        curl.exe -fsSL --retry 2 'https://dl.grafana.com/grafana/release/13.2.0/grafana_13.2.0_32077357341_windows_amd64.tar.gz' -o $archive
        if ($LASTEXITCODE) { throw 'Grafana download failed' }
    }
    if ((Get-FileHash $archive).Hash -ne '3359fa6fffb1fdf12f5424b3f1b5929b3d97a0db6b66d39087dd2cf83e1780ba') { throw 'Invalid Grafana archive' }
    tar.exe -xf $archive -C $dir --strip-components 1
    if ($LASTEXITCODE) { throw 'Grafana extraction failed' }
    New-Item -ItemType File "$dir/.ready" | Out-Null
    Remove-Item -LiteralPath $archive
}
$credential=Join-Path $root '.data/grafana-password.txt'
New-Item -ItemType Directory -Force "$root/.data/grafana" | Out-Null
if (!(Test-Path $credential)) {
    [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24)) | Set-Content -LiteralPath $credential -Encoding ascii
}
$env:GF_SECURITY_ADMIN_PASSWORD=(Get-Content $credential -Raw).Trim()
$env:GF_SERVER_HTTP_ADDR='127.0.0.1'
$env:GF_SERVER_HTTP_PORT='3000'
$env:GF_USERS_ALLOW_SIGN_UP='false'
$env:GF_ANALYTICS_REPORTING_ENABLED='false'
$env:GF_ANALYTICS_CHECK_FOR_UPDATES='false'
$env:GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES='false'
$env:GF_PLUGINS_PREINSTALL_DISABLED='true'
$env:GF_PATHS_DATA="$root/.data/grafana"
$env:GF_PATHS_PROVISIONING="$root/infra/grafana/provisioning"
$env:FLOWKERNEL_DASHBOARD_PATH=("$root/infra/grafana/dashboards").Replace('\','/')
$env:GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH="$env:FLOWKERNEL_DASHBOARD_PATH/flowkernel.json"
Push-Location $dir
try {
    & "$dir/bin/grafana.exe" server --homepath $dir
    if ($LASTEXITCODE) { throw 'Grafana failed' }
} finally {
    Remove-Item Env:GF_SECURITY_ADMIN_PASSWORD -ErrorAction SilentlyContinue
    Pop-Location
}
