# Register only Fold Desk user hooks. Never replace a pre-existing hook file.
[CmdletBinding()]
param([ValidateSet('Enable','Disable','Status')][string]$Action='Status',
      [ValidateSet('Codex','Antigravity','Both')][string]$App='Both')
$ErrorActionPreference='Stop'
$installed=Join-Path $env:ProgramFiles 'FoldDesk\folddesk-notify.exe'
$cli='C:/PROGRA~1/FoldDesk/folddesk-notify.exe'
$homeCodex=if($env:CODEX_HOME){$env:CODEX_HOME}else{Join-Path $HOME '.codex'}
if($Action -eq 'Enable'){
    if(!(Test-Path -LiteralPath $installed -PathType Leaf) -or
       !(Test-Path -LiteralPath $cli -PathType Leaf) -or
       ((Get-FileHash -LiteralPath $installed).Hash -ne (Get-FileHash -LiteralPath $cli).Hash) -or
       ([version](Get-Item -LiteralPath $installed).VersionInfo.FileVersion -lt [version]'0.6.4.0')){
        throw 'Fold Desk 0.6.4 or newer is required at the original installation path.'
    }
}
function Get-FoldDeskEventSet([string]$Name,[string[]]$Events) {
    $data=[ordered]@{}
    foreach ($event in $Events) {
        $handler=[ordered]@{type='command';command="$cli hook $Name";timeout=5}
        $block=[ordered]@{hooks=@($handler)}
        if($event -eq 'PreToolUse'){
            $block['matcher']=if($Name -eq 'codex'){'^(request_user_input|request_user_input_async|functions\.request_user_input_async|mcp__message_user__request_user_input_async)$'}else{'^ask_question$'}
        }
        $data[$event]=@($block)
    }
    return $data
}
$targets=[ordered]@{
    Codex=@{
        Path=Join-Path $homeCodex 'hooks.json'
        Config=[ordered]@{description='Fold Desk task status';hooks=(Get-FoldDeskEventSet 'codex' @('UserPromptSubmit','PostToolUse','PermissionRequest','PreToolUse','Stop'))}
    }
    Antigravity=@{
        Path=Join-Path $HOME '.gemini\config\hooks.json'
        Config=[ordered]@{'fold-desk-status'=(Get-FoldDeskEventSet 'antigravity' @('PreInvocation','PreToolUse','Stop'))}
    }
}
foreach($name in $targets.Keys) {
    if($App -ne 'Both' -and $App -ne $name){continue}
    $item=$targets[$name]
    $path=$item.Path
    $dir=Split-Path -Parent $path
    $content=($item.Config | ConvertTo-Json -Depth 12 -Compress)
    $bytes=[Text.UTF8Encoding]::new($false).GetBytes($content)
    $has=Test-Path -LiteralPath $path
    if($has) {
        $file=Get-Item -LiteralPath $path -Force
        if($file.Attributes -band [IO.FileAttributes]::ReparsePoint -or $file.Length -ne $bytes.Length -or
           [IO.File]::ReadAllText($path) -cne $content){
            Write-Output "$name existing customization left untouched"
            continue
        }
    }
    if($Action -eq 'Enable' -and !$has) {
        if(!(Test-Path -LiteralPath $dir -PathType Container)){throw "Cannot find the local $name configuration directory"}
        $stream=[IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush()}finally{$stream.Dispose()}
        $has=$true
    } elseif($Action -eq 'Disable' -and $has){
        Remove-Item -LiteralPath $path
        $has=$false
    }
    [pscustomobject]@{Application=$name;Registered=$has;Config=$path}
}
