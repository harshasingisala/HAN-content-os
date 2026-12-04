# Use only against synthetic fixture data in the two separately named local stacks.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$env:HAN_SUPABASE_CLI_IN_WSL = '1'
. ./scripts/use-local-supabase.ps1
$restoreRaw = wsl -d Ubuntu -e env DO_NOT_TRACK=1 SUPABASE_TELEMETRY_DISABLED=1 .recovery/cli/package/bin/supabase --workdir .recovery/restore status -o json
$restoreStatus = ($restoreRaw -join [Environment]::NewLine) | ConvertFrom-Json
$env:HAN_RESTORE_DB_URL = $restoreStatus.DB_URL
$env:HAN_RESTORE_SERVICE_KEY = if ($restoreStatus.SECRET_KEY) { $restoreStatus.SECRET_KEY } else { $restoreStatus.SERVICE_ROLE_KEY }
$env:HAN_RESTORE_PUBLIC_KEY = if ($restoreStatus.PUBLISHABLE_KEY) { $restoreStatus.PUBLISHABLE_KEY } else { $restoreStatus.ANON_KEY }
Remove-Variable restoreRaw,restoreStatus
node scripts/rehearse-local-recovery.mjs
