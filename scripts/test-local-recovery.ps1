# Use only against synthetic fixture data in the two separately named local stacks.
param([ValidateSet('phase1', 'mega_phase2')][string]$Stack = 'phase1')
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$env:HAN_SUPABASE_CLI_IN_WSL = '1'
$source = if ($Stack -eq 'mega_phase2') { 'mega_phase2_clean' } else { 'phase1' }
$restoreRoot = if ($Stack -eq 'mega_phase2') { '.recovery/mega-phase2-restore' } else { '.recovery/restore' }
$project, $apiPort, $dbPort = if ($Stack -eq 'mega_phase2') { 'han_content_mega_phase2_restore'; 55361; 55362 } else { 'han_content_restore'; 55331; 55332 }
$config = Get-Content -Raw -LiteralPath "$restoreRoot/supabase/config.jsonc" | ConvertFrom-Json
if ($config.project_id -ne $project -or $config.api.port -ne $apiPort -or $config.db.port -ne $dbPort) {
  throw 'Unexpected recovery target configuration.'
}
. ./scripts/use-local-supabase.ps1 -Stack $source
$restoreRaw = wsl -d Ubuntu -e env DO_NOT_TRACK=1 SUPABASE_TELEMETRY_DISABLED=1 .recovery/cli/package/bin/supabase --workdir $restoreRoot status -o json
$restoreStatus = ($restoreRaw -join [Environment]::NewLine) | ConvertFrom-Json
if ([uri]$restoreStatus.API_URL -ne [uri]"http://127.0.0.1:$apiPort") { throw 'Unexpected recovery API endpoint.' }
$env:HAN_RESTORE_DB_URL = $restoreStatus.DB_URL
$env:HAN_RESTORE_SERVICE_KEY = if ($restoreStatus.SECRET_KEY) { $restoreStatus.SECRET_KEY } else { $restoreStatus.SERVICE_ROLE_KEY }
$env:HAN_RESTORE_PUBLIC_KEY = if ($restoreStatus.PUBLISHABLE_KEY) { $restoreStatus.PUBLISHABLE_KEY } else { $restoreStatus.ANON_KEY }
Remove-Variable restoreRaw,restoreStatus
node scripts/rehearse-local-recovery.mjs
