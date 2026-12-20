param(
  [Parameter(Mandatory)] $Signature,
  [Parameter(Mandatory)] [string] $SigningPolicy,
  [string] $AppSigner
)

$file = $Signature.Path
$signer = $Signature.SignerCertificate
if (-not $signer.Thumbprint) { throw "$file is not signed." }
if (-not $Signature.TimeStamperCertificate) { throw "$file is signed without a timestamp." }
if ($AppSigner -and $AppSigner -ne $signer.Thumbprint) {
  throw "$file has a different signer from the Windows app."
}

if ($signer.Subject -eq $signer.Issuer) {
  if ($SigningPolicy -cne "test-signing") { throw "$file has a self-signed certificate under $SigningPolicy." }
  # CERT_E_UNTRUSTEDROOT (0x800B0109), in the runner's language.
  $untrustedRoot = [System.ComponentModel.Win32Exception]::new(-2146762487).Message
  if ($Signature.StatusMessage -eq $untrustedRoot -or $Signature.Status -eq "Valid") {
    [Console]::WriteLine("::warning title=Test signature::$file has a self-signed test certificate.")
    return "self-signed test certificate"
  }
}
if ($Signature.Status -ne "Valid") { throw "$file has an invalid signature: $($Signature.StatusMessage)" }
return "valid"
