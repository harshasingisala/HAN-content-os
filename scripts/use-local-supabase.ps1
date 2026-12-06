# Dot source this script in PowerShell. It does not print credentials.
param([ValidateSet('phase1', 'mega_phase2', 'mega_phase2_clean', 'mega_phase2_audit', 'phase25_upgrade')][string]$Stack = 'phase1')
$hanCli = '.recovery/cli/package/bin/supabase'
$hanWorkdir, $hanApiPort, $hanDbPort = switch ($Stack) {
  'mega_phase2' { '.recovery/mega-phase2-dev'; 55341; 55342 }
  'mega_phase2_clean' { '.recovery/mega-phase2-clean'; 55351; 55352 }
  'mega_phase2_audit' { '.recovery/mega-phase2-release-audit'; 55441; 55442 }
  'phase25_upgrade' { '.recovery/phase25-upgrade'; 55461; 55462 }
  'phase1' { '.'; 55321; 55322 }
}
if ($env:HAN_SUPABASE_CLI_IN_WSL -eq '1') {
  $hanRawStatus = wsl -d Ubuntu -e env DO_NOT_TRACK=1 SUPABASE_TELEMETRY_DISABLED=1 $hanCli --workdir $hanWorkdir status -o json
} else {
  $env:DO_NOT_TRACK = '1'
  $env:SUPABASE_TELEMETRY_DISABLED = '1'
  $hanRawStatus = & node node_modules/supabase/dist/supabase.js --workdir $hanWorkdir status -o json
}
if ($LASTEXITCODE -ne 0) { throw 'Local Supabase status failed.' }
$hanStatus = ($hanRawStatus -join [Environment]::NewLine) | ConvertFrom-Json
if ([uri]$hanStatus.API_URL -ne [uri]"http://127.0.0.1:$hanApiPort" -or
  ([uri]$hanStatus.DB_URL).Host -ne '127.0.0.1' -or ([uri]$hanStatus.DB_URL).Port -ne $hanDbPort) {
  throw 'Local Supabase status returned unexpected API or database endpoints.'
}
$env:HAN_TEST_STACK = $Stack
$env:HAN_TEST_API_URL = "http://127.0.0.1:$hanApiPort"
$env:HAN_TEST_DB_URL = $hanStatus.DB_URL
$env:HAN_TEST_PUBLIC_KEY = if ($hanStatus.PUBLISHABLE_KEY) { $hanStatus.PUBLISHABLE_KEY } else { $hanStatus.ANON_KEY }
$env:HAN_TEST_SERVICE_KEY = if ($hanStatus.SECRET_KEY) { $hanStatus.SECRET_KEY } else { $hanStatus.SERVICE_ROLE_KEY }
if (!$env:HAN_TEST_PUBLIC_KEY -or !$env:HAN_TEST_DB_URL -or !$env:HAN_TEST_SERVICE_KEY) { throw 'Local status is missing required values.' }
Remove-Variable hanRawStatus,hanStatus
