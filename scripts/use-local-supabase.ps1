# Dot source this script in PowerShell. It does not print credentials.
$hanCli = '.recovery/cli/package/bin/supabase'
if ($env:HAN_SUPABASE_CLI_IN_WSL -eq '1') {
  $hanRawStatus = wsl -d Ubuntu -e env DO_NOT_TRACK=1 SUPABASE_TELEMETRY_DISABLED=1 $hanCli status -o json
} else {
  $env:DO_NOT_TRACK = '1'
  $env:SUPABASE_TELEMETRY_DISABLED = '1'
  $hanRawStatus = & node node_modules/supabase/dist/supabase.js status -o json
}
if ($LASTEXITCODE -ne 0) { throw 'Local Supabase status failed.' }
$hanStatus = ($hanRawStatus -join [Environment]::NewLine) | ConvertFrom-Json
$env:HAN_TEST_API_URL = 'http://127.0.0.1:55321'
$env:HAN_TEST_DB_URL = $hanStatus.DB_URL
$env:HAN_TEST_PUBLIC_KEY = if ($hanStatus.PUBLISHABLE_KEY) { $hanStatus.PUBLISHABLE_KEY } else { $hanStatus.ANON_KEY }
$env:HAN_TEST_SERVICE_KEY = if ($hanStatus.SECRET_KEY) { $hanStatus.SECRET_KEY } else { $hanStatus.SERVICE_ROLE_KEY }
if (!$env:HAN_TEST_PUBLIC_KEY -or !$env:HAN_TEST_DB_URL -or !$env:HAN_TEST_SERVICE_KEY) { throw 'Local status is missing required values.' }
Remove-Variable hanRawStatus,hanStatus
