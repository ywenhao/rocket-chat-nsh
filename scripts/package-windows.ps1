# PowerShell 7, NSIS and WiX on PATH. Sign only on an ephemeral release runner.
param(
  [string]$Payload = 'dist\Rocket Chat NSH',
  [string]$Out = 'dist'
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$Payload = (Resolve-Path -LiteralPath $Payload).Path
$Out = (Resolve-Path -LiteralPath $Out).Path
$config = Get-Content -Raw -LiteralPath "$Payload\nsh\app.json" | ConvertFrom-Json
if ($config.id -ne 'io.github.ywenhao.rocketchatnsh' -or $config.version -notmatch '^\d+\.\d+\.\d+$') {
  throw 'Invalid Windows package identity'
}
$version = $config.version
$packaging = (Resolve-Path "$PSScriptRoot\..\packaging\windows").Path
$prefix = "$Out\rocket-chat-nsh-windows-x64"
$signArgs = @()
$certificate = $null
$temp = New-TemporaryFile

function Protect-Artifact([string]$File) {
  if (!$certificate) { return }
  & signtool.exe sign @signArgs $File
  & signtool.exe verify /pa /all $File
  $signature = Get-AuthenticodeSignature -LiteralPath $File
  if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate -or
      $signature.SignerCertificate.Thumbprint -ne $certificate.Thumbprint) {
    throw "Unexpected Authenticode identity or missing timestamp for $File"
  }
}

try {
  $nsis = @('/V2', "/DPAYLOAD=$Payload", "/DVERSION=$version", "/DOUTPUT=$prefix-setup.exe")
  if ($env:WINDOWS_PFX_BASE64 -or $env:WINDOWS_PFX_PASSWORD) {
    if (!$env:WINDOWS_PFX_BASE64 -or !$env:WINDOWS_PFX_PASSWORD) {
      throw 'Both Windows signing secrets are required'
    }
    $sdk = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" |
      Sort-Object FullName -Descending | Select-Object -First 1
    if (!$sdk) { throw 'Windows SDK signing tools are missing' }
    $env:Path = "$($sdk.DirectoryName);$env:Path"
    [IO.File]::WriteAllBytes($temp.FullName, [Convert]::FromBase64String($env:WINDOWS_PFX_BASE64))
    $password = ConvertTo-SecureString $env:WINDOWS_PFX_PASSWORD -AsPlainText -Force
    $certificate = Import-PfxCertificate -CertStoreLocation Cert:\CurrentUser\My -FilePath $temp.FullName -Password $password |
      Where-Object HasPrivateKey | Select-Object -First 1
    if (!$certificate) { throw 'The PFX has no signing key' }
    Remove-Item Env:WINDOWS_PFX_PASSWORD, Env:WINDOWS_PFX_BASE64
    Remove-Item -LiteralPath $temp.FullName -Force
    $signArgs = @('/sha1', $certificate.Thumbprint, '/fd', 'SHA256',
      '/tr', 'http://timestamp.digicert.com', '/td', 'SHA256')
    $nsis += '/DSIGN_COMMAND=signtool.exe sign ' + ($signArgs -join ' ')
  } elseif ($env:REQUIRE_SIGNING -eq 'true') {
    throw 'Windows signing required but not configured'
  } else {
    Write-Host 'Building unsigned Windows artifacts'
  }

  Protect-Artifact "$Payload\Rocket Chat NSH.exe"
  Protect-Artifact "$Payload\nsh\assets\rc-native.exe"
  & makensis.exe @nsis "$packaging\installer.nsi"
  $defines = @('-d', "Version=$version", '-d', "Payload=$Payload")
  & wix.exe build -arch x64 @defines -pdbtype none -o "$prefix.msi" "$packaging\enterprise.wxs"
  Protect-Artifact "$prefix-setup.exe"
  Protect-Artifact "$prefix.msi"

  # The updater and both installers must ship exactly the same signed binaries.
  $zip = "$prefix.zip"
  if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip }
  [IO.Compression.ZipFile]::CreateFromDirectory($Payload, $zip, 'Optimal', $true)
} finally {
  if ($certificate) { Remove-Item "Cert:\CurrentUser\My\$($certificate.Thumbprint)" -DeleteKey }
  Remove-Item -LiteralPath $temp.FullName -Force -ErrorAction SilentlyContinue
}
