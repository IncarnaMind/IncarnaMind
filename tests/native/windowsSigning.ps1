$ErrorActionPreference = "Stop"
$verify = Join-Path $PSScriptRoot "../../scripts/verifyWindowsSignature.ps1"
$certificate = @{ Subject = "Test publisher"; Issuer = "Test issuer"; Thumbprint = "one" }
$signature = @{
  Path = "fixture.exe"
  Status = "Valid"
  SignerCertificate = $certificate
  TimeStamperCertificate = $true
}

function Assert-RejectedSignature([string] $Reason, [string] $Policy = "release-signing") {
  try {
    & $verify -Signature $signature -SigningPolicy $Policy -AppSigner "one"
  } catch {
    if ($_.Exception.Message -like "*$Reason*") { return }
    throw
  }
  throw "Expected $Policy to reject the signature for $Reason."
}

$result = & $verify -Signature $signature -SigningPolicy "release-signing" -AppSigner "one"
if ($result -ne "valid") { throw "A valid timestamped signature was rejected." }
$signature.SignerCertificate = $null
Assert-RejectedSignature "not signed"
$signature.SignerCertificate = $certificate
$signature.TimeStamperCertificate = $null
Assert-RejectedSignature "without a timestamp"
$signature.TimeStamperCertificate = $true
$certificate.Thumbprint = "two"
Assert-RejectedSignature "different signer"
$certificate.Thumbprint = "one"
$certificate.Issuer = $certificate.Subject
Assert-RejectedSignature "self-signed"
$signature.Status = "NotTrusted"
$signature.StatusMessage = [System.ComponentModel.Win32Exception]::new(-2146762487).Message
Assert-RejectedSignature "self-signed"
$result = & $verify -Signature $signature -SigningPolicy "test-signing"
if ($result -ne "self-signed test certificate") { throw "The test signature needs a warning." }
$certificate.Issuer = "Different issuer"
Assert-RejectedSignature "invalid signature" "test-signing"
$certificate.Issuer = $certificate.Subject
$signature.Status = "HashMismatch"
$signature.StatusMessage = "The file has changed."
Assert-RejectedSignature "invalid signature" "test-signing"
