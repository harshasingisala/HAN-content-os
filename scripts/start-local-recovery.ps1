# Run from the repository root with WSL Ubuntu and the pinned Linux CLI ready.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$hanRoot = '.recovery/restore'
if (Test-Path -LiteralPath "$hanRoot/supabase/config.jsonc") { throw 'A recovery target already exists. Use a new isolated target for a repeat.' }
[void][IO.Directory]::CreateDirectory((Join-Path (Get-Location) "$hanRoot/supabase/migrations"))
$config = (Get-Content -Raw -LiteralPath 'supabase/config.jsonc').Replace('han_content_phase1','han_content_restore').Replace('55321','55331').Replace('55322','55332').Replace('55320','55330')
Set-Content -LiteralPath "$hanRoot/supabase/config.jsonc" -Value $config -Encoding utf8
Copy-Item -LiteralPath (Get-ChildItem supabase/migrations/*.sql).FullName -Destination "$hanRoot/supabase/migrations"
wsl -d Ubuntu -e bash -lc 'export DO_NOT_TRACK=1 SUPABASE_TELEMETRY_DISABLED=1; .recovery/cli/package/bin/supabase --workdir .recovery/restore start --network-id han-content-local-loopback > .recovery/restore-start.log 2>&1'
wsl -d Ubuntu -e docker ps --filter name=han_content_restore --format '{{.Names}}:{{.Ports}}'
