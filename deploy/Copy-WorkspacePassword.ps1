param([string] $Kubeconfig = "$env:USERPROFILE/.kube/argocd-chorli.config")

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$encoded = kubectl --kubeconfig $Kubeconfig -n quest-labs get secret quest-labs-config -o jsonpath='{.data.Owner__Password}'
if (-not $encoded) { throw 'The workspace password is missing.' }
[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded)) | Set-Clipboard
Write-Output 'Workspace password copied to the clipboard.'
