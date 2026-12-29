param(
    [string] $Kubeconfig = "$env:USERPROFILE/.kube/argocd-chorli.config",
    [string] $Revision = 'HEAD'
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = Split-Path -Parent $PSScriptRoot
$target = 'codedthought@192.168.0.157'
$sshOptions = @(
    '-o', 'BatchMode=yes',
    '-o', "UserKnownHostsFile=$env:USERPROFILE/.ssh/argocd_jarvis_known_hosts",
    '-i', "$env:USERPROFILE/.ssh/jarvis_homeassistant_codex"
)

$commit = git -C $root rev-parse --verify "$Revision^{commit}"
$image = 'localhost/quest-labs:' + $commit.Substring(0, 12)
$archive = [System.IO.Path]::GetTempFileName()
$remoteArchive = $null
try {
    git -C $root archive --format=tar --output=$archive $commit
    $remoteArchive = ssh @sshOptions $target 'mktemp /tmp/quest-labs.XXXXXXXX.tar'
    if ($remoteArchive -notmatch '^/tmp/quest-labs\.[A-Za-z0-9]+\.tar$') {
        throw 'Jarvis returned an unexpected temporary path.'
    }
    scp @sshOptions $archive ('{0}:{1}' -f $target, $remoteArchive)
    ssh @sshOptions $target "sudo -n docker build -t $image - < $remoteArchive"
    ssh @sshOptions $target "bash -o pipefail -c 'sudo -n docker save $image | sudo -n k3s ctr images import -'"

    kubectl --kubeconfig $Kubeconfig apply -f (Join-Path $PSScriptRoot 'namespace.yaml')
    $manifest = (git -C $root show "$($commit):deploy/app.yaml") -join [Environment]::NewLine
    $manifest.Replace('localhost/quest-labs:deployment', $image) | kubectl --kubeconfig $Kubeconfig apply -f -
    kubectl --kubeconfig $Kubeconfig -n quest-labs rollout status deployment/quest-labs --timeout=160s
}
finally {
    if ($remoteArchive -match '^/tmp/quest-labs\.[A-Za-z0-9]+\.tar$') {
        ssh @sshOptions $target "rm -f -- $remoteArchive"
    }
    Remove-Item -LiteralPath $archive
}
