# Prepare a real, pinned upgrade baseline in the temporary runner directory.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$nsis = "${env:ProgramFiles(x86)}\NSIS"
if (!(Test-Path "$nsis\makensis.exe")) { choco install nsis -y --no-progress }
dotnet tool install --tool-path "$env:RUNNER_TEMP\wix" wix --version 5.0.2
"$env:RUNNER_TEMP\wix" >> $env:GITHUB_PATH
$nsis >> $env:GITHUB_PATH
$env:Path = "$env:RUNNER_TEMP\wix;$nsis;$env:Path"
$env:DOTNET_ROLL_FORWARD = 'Major'
$old = Join-Path $env:RUNNER_TEMP 'previous'
$url = 'https://github.com/ywenhao/rocket-chat-nsh/releases/download/v0.3.21/rocket-chat-nsh-windows-x64.zip'
curl.exe -fsSL --retry 3 -o "$env:RUNNER_TEMP\old.zip" $url
if ((Get-FileHash "$env:RUNNER_TEMP\old.zip").Hash -ne 'abb2aad8e1291e0ebd846f2d9c1a91240651d6f2a0871b51672abe250fadcb95') {
  throw 'Unexpected baseline package'
}
Expand-Archive "$env:RUNNER_TEMP\old.zip" -DestinationPath $old
./scripts/package-windows.ps1 -Payload "$old\Rocket Chat NSH" -Out $old
