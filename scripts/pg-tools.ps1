$ErrorActionPreference='Stop'
$root = Split-Path $PSScriptRoot
$client = "$root/.tools/pgcli"
if (!(Test-Path "$client/pg_dump.exe") -or !(Test-Path "$client/pg_restore.exe") -or !(Test-Path "$client/psql.exe")) {
    $archive = "$root/.tools/pgcli.zip"
    New-Item -ItemType Directory -Force $client | Out-Null
    curl.exe -fLsS --retry 2 'https://get.enterprisedb.com/postgresql/postgresql-17.12-1-windows-x64-binaries.zip' -o $archive
    if ($LASTEXITCODE -or (Get-FileHash $archive).Hash -ne 'A2CD8A774389347B70BE7748AC4A37EF43CB6EE539C5FC3E85AE264B15E4A04C') {
        throw 'PostgreSQL client checksum failed'
    }
    tar.exe -xf $archive -C $client --strip-components 2 'pgsql/bin/*.dll' 'pgsql/bin/pg_dump.exe' 'pgsql/bin/pg_restore.exe' 'pgsql/bin/psql.exe'
    if ($LASTEXITCODE) { throw 'PostgreSQL client extraction failed' }
    Remove-Item -LiteralPath $archive
}
& "$client/pg_restore.exe" --version
if ($LASTEXITCODE) { throw 'PostgreSQL tools unavailable' }
