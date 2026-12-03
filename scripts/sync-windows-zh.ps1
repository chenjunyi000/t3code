$ErrorActionPreference = 'Stop'

function Invoke-Git {
    & git @args
    if ($LASTEXITCODE -ne 0) {
        throw "git $($args -join ' ') failed (exit $LASTEXITCODE)."
    }
}

Push-Location (Join-Path $PSScriptRoot '..')
try {
    if ((Invoke-Git branch --show-current) -ne 'windows-zh') {
        throw 'Switch to windows-zh before syncing.'
    }
    if (Invoke-Git status --porcelain) {
        throw 'Commit or stash local changes before syncing.'
    }
    if ('upstream' -notin (Invoke-Git remote)) {
        Invoke-Git remote add upstream https://github.com/pingdotgg/t3code.git
    }

    Invoke-Git fetch --no-tags upstream refs/heads/main:refs/remotes/upstream/main
    Invoke-Git merge --no-edit refs/remotes/upstream/main
}
finally {
    Pop-Location
}
