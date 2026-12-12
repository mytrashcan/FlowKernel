$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$base='http://127.0.0.1:8787'
$prom='http://127.0.0.1:9090/api/v1'
$graf='http://127.0.0.1:3000/api'
if ((Invoke-WebRequest "$base/actuator/prometheus" -SkipHttpErrorCheck).StatusCode -ne 401) {
    throw 'Expected unauthenticated scrape to fail'
}
$session=Invoke-RestMethod "$base/api/session" -SessionVariable web
$login=@{ username='admin'; password=(Get-Content "$root/.data/admin-password.txt" -Raw).Trim() }
Invoke-RestMethod "$base/api/login" -WebSession $web -Method Post -Body $login -Headers @{'X-CSRF-TOKEN'=$session.csrf} | Out-Null
$session=Invoke-RestMethod "$base/api/session" -WebSession $web
try {
    $stats=Invoke-RestMethod "$base/api/operations" -WebSession $web
    if ($stats.buckets.Count -ne 12) { throw 'Missing time buckets' }
    $sum=($stats.buckets | ForEach-Object { $_.succeeded + $_.failed } | Measure-Object -Sum).Sum
    if ($sum -ne $stats.hour.completed) { throw 'Inconsistent completion counts' }
} finally {
    Invoke-RestMethod "$base/api/logout" -WebSession $web -Method Post -Headers @{'X-CSRF-TOKEN'=$session.csrf} | Out-Null
}
$target=(Invoke-RestMethod "$prom/targets").data.activeTargets | Where-Object { $_.labels.job -eq 'flowkernel' }
if ($target.health -ne 'up') { throw 'Prometheus target is down' }
$rules=(Invoke-RestMethod "$prom/rules").data.groups | Where-Object name -eq flowkernel
if ($rules.rules.Count -ne 4 -or ($rules.rules | Where-Object health -ne ok)) { throw 'Rule evaluation failed' }
$auth=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('admin:'+(Get-Content "$root/.data/grafana-password.txt" -Raw).Trim()))
$headers=@{Authorization="Basic $auth"}
$dashboard=(Invoke-RestMethod "$graf/dashboards/uid/flowkernel-ops" -Headers $headers).dashboard
if ($dashboard.panels.Count -ne 6) { throw 'Unexpected dashboard' }
$count=0
foreach ($panel in $dashboard.panels) {
    foreach ($q in $panel.targets) {
        $query=[uri]::EscapeDataString($q.expr)
        $result=Invoke-RestMethod "$graf/datasources/proxy/uid/flowkernel-prom/api/v1/query?query=$query" -Headers $headers
        if ($result.status -ne 'success' -or !$result.data.result.Count) { throw "No series for $($q.expr)" }
        $count++
    }
}
Write-Host "Console: $($stats.workers.online) workers, $sum attempts / hour. Prometheus: target up, 4 rules OK. Grafana: 6 panels, $count queries OK."
