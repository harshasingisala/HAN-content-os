# Run from the repository root. A pre-existing target is refused.
param([ValidateSet('dev', 'clean', 'restore', 'media-check')][string]$Target = 'dev')
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$project, $port = switch ($Target) {
  'dev' { 'han_content_mega_phase2'; 55340 }
  'clean' { 'han_content_mega_phase2_clean'; 55350 }
  'restore' { 'han_content_mega_phase2_restore'; 55360 }
  'media-check' { 'han_content_mega_phase2_media_check'; 55370 }
}
$root = ".recovery/mega-phase2-$Target"
$configPath = "$root/supabase/config.jsonc"
$networkName = 'han-content-local-loopback'
$apiPort = $port + 1
$dbPort = $port + 2

if (Test-Path -LiteralPath $root) { throw 'The isolated target directory already exists.' }
$network = wsl -d Ubuntu -e docker network inspect $networkName --format '{{json .Options}}' | ConvertFrom-Json
if ($network.'com.docker.network.bridge.host_binding_ipv4' -ne '127.0.0.1') { throw 'Expected a loopback-only Docker network.' }
$containers = wsl -d Ubuntu -e docker ps -a --format '{{.Names}} {{.Ports}}'
$volumes = wsl -d Ubuntu -e docker volume ls --format '{{.Name}}'
if ($containers -match "_$project(?:\s|$)|:(?:$port|$apiPort|$dbPort)->" -or $volumes -match "_$project$") {
  throw 'The selected Phase 2 name or ports are already in use.'
}

$null = New-Item -ItemType Directory -Path "$root/supabase/migrations"
$config = (Get-Content -Raw -LiteralPath 'supabase/config.jsonc').Replace('han_content_phase1', $project).
  Replace('55321', "$apiPort").Replace('55322', "$dbPort").Replace('55320', "$port").Replace('"20MiB"', '"50MiB"')
$parsed = $config | ConvertFrom-Json
if ($parsed.project_id -ne $project -or $parsed.api.port -ne $apiPort -or
    $parsed.db.port -ne $dbPort -or $parsed.db.shadow_port -ne $port) { throw 'Invalid target configuration.' }
Set-Content -LiteralPath $configPath -Value $config -Encoding utf8
Copy-Item -LiteralPath (Get-ChildItem -File supabase/migrations/*.sql).FullName -Destination "$root/supabase/migrations"

# Capture CLI output privately. Startup can print development credentials.
$log = (Join-Path (Get-Location) "$root/start.log")
$priorNativePreference = $PSNativeCommandUseErrorActionPreference
$PSNativeCommandUseErrorActionPreference = $false
try {
  wsl -d Ubuntu -e env DO_NOT_TRACK=1 SUPABASE_TELEMETRY_DISABLED=1 .recovery/cli/package/bin/supabase --workdir $root start --network-id $networkName *> $log
  if ($LASTEXITCODE) { throw "Isolated stack startup failed. Inspect $root/start.log privately." }
} finally {
  $PSNativeCommandUseErrorActionPreference = $priorNativePreference
}
$dbBinding = wsl -d Ubuntu -e docker port "supabase_db_$project" 5432
$apiBinding = wsl -d Ubuntu -e docker port "supabase_kong_$project" 8000
if ($dbBinding.Trim() -ne "127.0.0.1:$dbPort" -or $apiBinding.Trim() -ne "127.0.0.1:$apiPort") {
  throw 'The isolated stack has unexpected port bindings.'
}
Write-Output "$project is bound to loopback API $apiPort and database $dbPort."
