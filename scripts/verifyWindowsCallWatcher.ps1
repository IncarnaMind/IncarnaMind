param(
  [Parameter(Mandatory)] [string] $AppRoot,
  [switch] $Expected,
  [string] $Version,
  [string] $SigningPolicy
)

$ErrorActionPreference = "Stop"
$helper = Join-Path $AppRoot "resources/call-watcher.exe"
if (-not $Expected) {
  if (Test-Path -LiteralPath $helper) { throw "Call watcher is present in a build that did not request it." }
  return
}
if (-not (Test-Path -LiteralPath $helper -PathType Leaf)) { throw "The signed app is missing the call watcher." }

$info = (Get-Item -LiteralPath $helper).VersionInfo
if ($info.ProductName -cne "IncarnaMind" -or $info.ProductVersion -cne $Version) {
  throw "The call watcher's product name or version differs from this build."
}

$signature = Get-AuthenticodeSignature -LiteralPath $helper
if (-not $signature.SignerCertificate) { throw "The call watcher needs a timestamped signature." }
$app = Get-AuthenticodeSignature -LiteralPath (Join-Path $AppRoot "IncarnaMind.exe")
if (-not $app.SignerCertificate.Thumbprint) { throw "The Windows app is not signed." }
& "$PSScriptRoot/verifyWindowsSignature.ps1" -Signature $signature -SigningPolicy $SigningPolicy -AppSigner $app.SignerCertificate.Thumbprint
