# Exercise both installers on a clean Windows host.
param([string]$Version = (Get-Content -Raw nsh.json | ConvertFrom-Json).version)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Requires a disposable GitHub runner' }
$prefix = (Resolve-Path dist).Path + '\rocket-chat-nsh-windows-x64'
$old = Join-Path $env:RUNNER_TEMP 'previous\rocket-chat-nsh-windows-x64'
$custom = Join-Path $env:RUNNER_TEMP '聊天 client'
$machine = Join-Path $env:ProgramFiles 'Rocket Chat NSH Managed'
$portable = Join-Path $env:RUNNER_TEMP 'portable'
$marker = Join-Path $env:APPDATA 'io.github.ywenhao.rocketchatnsh\upgrade-test.txt'
$policy = 'ROCKET_CHAT_NSH_DISABLE_UPDATES'

function Invoke-Setup([string]$File, [string]$Arguments) {
  $result = Start-Process -FilePath $File -ArgumentList $Arguments -Wait -PassThru
  if ($result.ExitCode -ne 0) { throw "$File returned $($result.ExitCode)" }
}

function Test-Payload([string]$Root, [string]$ExpectedVersion) {
  $manifest = Get-Content -Raw -LiteralPath "$Root\nsh\app.json" | ConvertFrom-Json
  if ($manifest.version -ne $ExpectedVersion) { throw "Unexpected version in $Root" }
  foreach ($file in 'Rocket Chat NSH.exe', 'nsh\assets\rc-native.exe', 'nsh\bundle.nshc', 'nsh\icon.ico') {
    if (!(Test-Path -LiteralPath "$Root\$file")) { throw "Missing $Root\$file" }
    if ($ExpectedVersion -eq $version) {
      $expected = Get-FileHash -LiteralPath "dist\Rocket Chat NSH\$file"
      if ((Get-FileHash -LiteralPath "$Root\$file").Hash -ne $expected.Hash) {
        throw "Installed file differs from build: $file"
      }
    }
  }
}

function Test-Launch([string]$Root) {
  Test-Payload $Root $version
  $process = Start-Process -FilePath "$Root\Rocket Chat NSH.exe" -WorkingDirectory $env:RUNNER_TEMP -PassThru
  try {
    for ($i = 0; $i -lt 60; $i++) {
      $process.Refresh()
      if ($process.HasExited) { throw "Early exit from $Root" }
      if ($process.MainWindowHandle -ne 0 -and $process.Responding) {
        Start-Sleep -Seconds 2
        $process.Refresh()
        if (!$process.HasExited -and $process.MainWindowHandle -ne 0 -and $process.Responding) {
          Write-Host "Responsive window from $Root"
          return
        }
      }
      Start-Sleep -Milliseconds 500
    }
    throw "No responsive window for $Root"
  } finally {
    if (!$process.HasExited) { $process.Kill($true); $process.WaitForExit() }
  }
}

Expand-Archive -LiteralPath "$prefix.zip" -DestinationPath $portable
Test-Launch "$portable\Rocket Chat NSH"
New-Item -ItemType Directory -Force -Path (Split-Path $marker) | Out-Null
Set-Content -LiteralPath $marker -Value 'retained'
Invoke-Setup "$old-setup.exe" "/S /CurrentUser /D=$custom"
Test-Payload "$custom\app" '0.3.21'
Invoke-Setup "$prefix-setup.exe" '/S /CurrentUser'
Test-Launch "$custom\app"
$shortcut = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Rocket Chat NSH.lnk'
if (!(Test-Path $shortcut)) { throw 'Missing desktop shortcut' }
Invoke-Setup "$custom\Uninstall.exe" "/S /CurrentUser _?=$custom"
if ((Test-Path $shortcut) -or (Test-Path "$custom\app\Rocket Chat NSH.exe")) {
  throw 'Per-user uninstall left files or shortcuts'
}

Invoke-Setup msiexec.exe ('/i "{0}.msi" /qn /norestart DISABLE_AUTO_UPDATES=1' -f $old)
Test-Payload $machine '0.3.21'
Invoke-Setup msiexec.exe ('/i "{0}.msi" /qn /norestart' -f $prefix)
if ([Environment]::GetEnvironmentVariable($policy, 'Machine') -ne '1') {
  throw 'Machine update policy did not survive the upgrade'
}
[Environment]::SetEnvironmentVariable($policy, '1', 'Process')
Test-Launch $machine
Invoke-Setup msiexec.exe ('/x "{0}.msi" /qn /norestart' -f $prefix)
if ((Test-Path "$machine\Rocket Chat NSH.exe") -or [Environment]::GetEnvironmentVariable($policy, 'Machine')) {
  throw 'Managed uninstall left files or policy'
}
if ((Get-Content -LiteralPath $marker) -ne 'retained') { throw 'User data was removed' }
