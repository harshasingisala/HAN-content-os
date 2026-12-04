$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = '.recovery/mega-phase2-dev'
$config = Get-Content -Raw -LiteralPath "$root/supabase/config.jsonc" | ConvertFrom-Json
if ($config.project_id -ne 'han_content_mega_phase2' -or $config.api.port -ne 55341 -or
    $config.db.port -ne 55342 -or $config.db.shadow_port -ne 55340) {
  throw 'Unexpected Phase 2 development configuration.'
}
$container = 'supabase_db_han_content_mega_phase2'
if ((wsl -d Ubuntu -e docker port $container 5432).Trim() -ne '127.0.0.1:55342' -or
    (wsl -d Ubuntu -e docker port supabase_kong_han_content_mega_phase2 8000).Trim() -ne '127.0.0.1:55341') {
  throw 'Unexpected Phase 2 development port binding.'
}
$applied = wsl -d Ubuntu -e docker exec $container psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -Atc 'select version from supabase_migrations.schema_migrations'
foreach ($file in (Get-ChildItem -File supabase/migrations/*.sql)) {
  $target = "$root/supabase/migrations/$($file.Name)"
  if ((Test-Path -LiteralPath $target) -and
      (Get-FileHash -LiteralPath $file.FullName).Hash -eq (Get-FileHash -LiteralPath $target).Hash) {
    continue
  }
  if ($applied -contains $file.Name.Split('_')[0]) { throw "Applied migration differs from the isolated copy: $($file.Name)" }
  Copy-Item -LiteralPath $file.FullName -Destination $target
}
$cli = '.recovery/cli/package/bin/supabase'
wsl -d Ubuntu -e env DO_NOT_TRACK=1 SUPABASE_TELEMETRY_DISABLED=1 $cli --workdir $root db push --dry-run
wsl -d Ubuntu -e env DO_NOT_TRACK=1 SUPABASE_TELEMETRY_DISABLED=1 $cli --workdir $root db push
