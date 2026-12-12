$pg = "$tools/pg"
$data = "$root/.data"
if (!(Test-Path "$pg/bin/pg_ctl.exe")) {
    $url = 'https://repo.maven.apache.org/maven2/io/zonky/test/postgres/embedded-postgres-binaries-windows-amd64/17.12.0/embedded-postgres-binaries-windows-amd64-17.12.0.jar'
    curl.exe -fsSL --retry 2 $url -o "$tools/pg.jar"
    if ($LASTEXITCODE -or (Get-FileHash "$tools/pg.jar").Hash -ne 'BEBADBE868ED53ADB1C12033A381E41005915205EA9FEDAA2349F5467FA7016B') { throw 'Postgres checksum failed' }
    New-Item -ItemType Directory -Force $pg | Out-Null
    tar.exe -xf "$tools/pg.jar" -C $pg postgres-windows-x86_64.txz
    tar.exe -xf "$pg/postgres-windows-x86_64.txz" -C $pg
    if ($LASTEXITCODE) { throw 'Postgres extraction failed' }
}
New-Item -ItemType Directory -Force $data | Out-Null
if (!(Test-Path "$data/postgres/PG_VERSION")) {
    if (!(Test-Path "$data/password")) { [guid]::NewGuid().ToString('N') | Set-Content "$data/password" -Encoding ascii }
    & "$pg/bin/initdb.exe" -D "$data/postgres" -U flowkernel -A scram-sha-256 "--pwfile=$data/password" --locale=C -E UTF8
    if ($LASTEXITCODE) { throw 'Database initialization failed' }
}
$env:SPRING_DATASOURCE_PASSWORD = (Get-Content "$data/password" -Raw).Trim()
& "$pg/bin/pg_ctl.exe" status -D "$data/postgres" | Out-Null
if ($LASTEXITCODE) {
    & "$pg/bin/pg_ctl.exe" start -D "$data/postgres" -l "$data/postgres.log" -o '-h 127.0.0.1 -p 55432' -w
    if ($LASTEXITCODE) { throw 'Database startup failed' }
}
