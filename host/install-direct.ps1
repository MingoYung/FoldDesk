[CmdletBinding()]
param(
    [ValidateSet('Inspect','Install','Remove')][string]$Mode = 'Inspect',
    [string]$SourceExe,
    [ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$ExpectedSha256,
    [int]$InterfaceIndex,
    [ipaddress]$BindAddress
)
$ErrorActionPreference = 'Stop'
$root = [Environment]::GetFolderPath('ProgramFiles')
$folder = Join-Path $root 'FoldDesk'
$target = Join-Path $folder 'FoldDeskHost.exe'
$receipt = Join-Path $folder 'install-direct.json'
$menuFolder = [Environment]::GetFolderPath('Programs')
$menuLink = Join-Path $menuFolder 'FoldDesk Host.lnk'
$group = 'FoldDesk.Direct.v03'
$rules = @(
    @{ Name = 'FoldDesk.Direct.v03.Signal'; Protocol = 'TCP'; Port = 47989 },
    @{ Name = 'FoldDesk.Direct.v03.Media'; Protocol = 'UDP'; Port = 47990 }
)
if (-not [Environment]::Is64BitProcess) { throw 'Use 64-bit PowerShell.' }

function Assert-LocalPath([string]$Path) {
    if ([IO.Path]::GetFullPath($Path) -ne $Path) { throw "Unexpected path $Path" }
    if (Test-Path -LiteralPath $Path) {
        $item = Get-Item -LiteralPath $Path -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Refusing a redirected path: $Path" }
    }
}
foreach ($p in @($root,$folder,$target,$receipt)) { Assert-LocalPath $p }
function Verified-Hash([string]$Path) { (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToUpperInvariant() }

function Select-Binding {
    $choices = @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' -and (-not $InterfaceIndex -or $_.ifIndex -eq $InterfaceIndex) })
    if ($choices.Count -ne 1) { throw 'Select exactly one active physical adapter with -InterfaceIndex.' }
    $adapter = $choices[0]
    $addresses = @(Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $adapter.ifIndex |
        Where-Object { $_.AddressState -eq 'Preferred' -and -not $_.SkipAsSource -and
            (-not $BindAddress -or $_.IPAddress -eq $BindAddress.IPAddressToString) })
    if ($addresses.Count -ne 1) { throw 'Select one assigned physical IPv4 address with -BindAddress.' }
    $profiles = @(Get-NetConnectionProfile -InterfaceIndex $adapter.ifIndex)
    if ($profiles.Count -ne 1) { throw 'No unique active firewall profile for the chosen adapter.' }
    $profile = [string]$profiles[0].NetworkCategory
    if ($profile -eq 'DomainAuthenticated') { $profile = 'Domain' }
    if ($profile -notin @('Public','Private','Domain')) { throw 'Unknown firewall profile.' }
    [pscustomobject]@{ Address = $addresses[0].IPAddress; Alias = $adapter.Name; Index = $adapter.ifIndex; Profile = $profile }
}
function Owned-Rule([string]$Name, [string]$Store) {
    $rule = Get-NetFirewallRule -Name $Name -PolicyStore $Store -ErrorAction SilentlyContinue
    if ($rule) {
        $program = [Environment]::ExpandEnvironmentVariables((Get-NetFirewallApplicationFilter -AssociatedNetFirewallRule $rule).Program)
        if ($rule.Group -ne $group -or $program -ne $target) { throw "Unrelated firewall rule already uses $Name." }
    }
    $rule
}
function Matches($Rule, $Spec, $Binding) {
    if (-not $Rule) { return $false }
    $port = Get-NetFirewallPortFilter -AssociatedNetFirewallRule $Rule
    $address = Get-NetFirewallAddressFilter -AssociatedNetFirewallRule $Rule
    $adapter = Get-NetFirewallInterfaceFilter -AssociatedNetFirewallRule $Rule
    return ([string]$Rule.Enabled -eq 'True' -and [string]$Rule.Direction -eq 'Inbound' -and
        [string]$Rule.Action -eq 'Allow' -and [string]$Rule.Profile -eq $Binding.Profile -and
        [string]$Rule.EdgeTraversalPolicy -eq 'Block' -and [string]$port.Protocol -eq $Spec.Protocol -and
        [string]$port.LocalPort -eq [string]$Spec.Port -and [string]$port.RemotePort -eq 'Any' -and
        [string]$address.LocalAddress -eq $Binding.Address -and [string]$address.RemoteAddress -eq 'Any' -and
        [string]$adapter.InterfaceAlias -eq $Binding.Alias)
}
function Apply-Rule($Spec, $Binding) {
    $existing = Owned-Rule $Spec.Name 'PersistentStore'
    if (-not (Matches $existing $Spec $Binding)) {
        $argsForRule = @{ PolicyStore='PersistentStore'; Name=$Spec.Name; Direction='Inbound'; Action='Allow';
            Enabled='True'; Profile=$Binding.Profile; InterfaceAlias=$Binding.Alias; LocalAddress=$Binding.Address;
            RemoteAddress='Any'; Program=$target; Protocol=$Spec.Protocol; LocalPort=$Spec.Port;
            RemotePort='Any'; EdgeTraversalPolicy='Block'; ErrorAction='Stop' }
        if ($existing) {
            Set-NetFirewallRule @argsForRule | Out-Null
        } else {
            New-NetFirewallRule @argsForRule -DisplayName ("FoldDesk " + $Spec.Protocol + ' ' + $Spec.Port) -Group $group | Out-Null
        }
    }
    if (-not (Matches (Owned-Rule $Spec.Name 'ActiveStore') $Spec $Binding)) { throw "Effective firewall rule verification failed: $($Spec.Name)" }
}
function Delete-OurRules {
    foreach ($spec in $rules) {
        if (Owned-Rule $spec.Name 'PersistentStore') {
            Remove-NetFirewallRule -Name $spec.Name -PolicyStore PersistentStore -ErrorAction Stop
        }
    }
}
function Host-Running {
    @(Get-Process -Name 'FoldDeskHost' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $target }).Count -gt 0
}
function Remove-Leaf([string]$Path) {
    Assert-LocalPath $Path
    if ((Split-Path -Parent $Path) -ne $folder) { throw 'Invalid managed file path.' }
    if (Test-Path -LiteralPath $Path -PathType Leaf) { Remove-Item -LiteralPath $Path -ErrorAction Stop }
}
function Empty-Folder {
    if ((Test-Path -LiteralPath $folder -PathType Container) -and @(Get-ChildItem -LiteralPath $folder -Force).Count -eq 0) {
        [IO.Directory]::Delete($folder, $false)
    }
}
function Menu-State {
    Assert-LocalPath $menuLink
    if (-not (Test-Path -LiteralPath $menuLink -PathType Leaf)) { return 'Absent' }
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($menuLink)
    if ($link.TargetPath -eq $target -and -not $link.Arguments) { return 'Own' }
    return 'Other'
}
function Add-MenuEntry {
    $state = Menu-State
    if ($state -eq 'Other') { throw 'The Start menu shortcut name is already used.' }
    if ($state -eq 'Absent') {
        $link = (New-Object -ComObject WScript.Shell).CreateShortcut($menuLink)
        $link.TargetPath = $target
        $link.WorkingDirectory = $folder
        $link.IconLocation = $target + ',0'
        $link.WindowStyle = 1
        $link.Description = 'Open the FoldDesk foreground host for this Windows session.'
        $link.Save()
    }
    if ((Menu-State) -ne 'Own') { throw 'Start menu verification failed.' }
}
if ($Mode -eq 'Inspect') {
    $binding = Select-Binding
    [pscustomobject]@{ Application=$target; Interface=$binding.Alias; InterfaceIndex=$binding.Index;
        Address=$binding.Address; Profile=$binding.Profile; Installed=(Test-Path -LiteralPath $target -PathType Leaf);
        Running=(Host-Running); SignalRule=(Matches (Owned-Rule $rules[0].Name 'ActiveStore') $rules[0] $binding);
        MediaRule=(Matches (Owned-Rule $rules[1].Name 'ActiveStore') $rules[1] $binding) }
    return
}
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Administrator rights are needed for program installation and firewall rules.' }
$gate = [Threading.Mutex]::new($false, 'Global\FoldDesk.Direct.v03.Install')
$acquired = $false
try {
    try { $acquired = $gate.WaitOne(1000) } catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (-not $acquired) { throw 'Another FoldDesk installation is in progress.' }
    if (Host-Running) { throw 'Close the FoldDesk host from its own console first.' }
    $old = $null
    if (Test-Path -LiteralPath $receipt -PathType Leaf) {
        $old = Get-Content -Raw -Encoding UTF8 -LiteralPath $receipt | ConvertFrom-Json
        if ($old.Product -ne $group -or $old.Sha256 -notmatch '^[0-9A-Fa-f]{64}$') { throw 'Unrecognized installation receipt.' }
    }
    $hadFile = Test-Path -LiteralPath $target -PathType Leaf
    if ($hadFile -and (-not $old -or (Verified-Hash $target) -ne $old.Sha256)) { throw 'The existing executable is unmanaged or has changed.' }
    if ($Mode -eq 'Remove') {
        Delete-OurRules
        if ((Menu-State) -eq 'Own') { Remove-Item -LiteralPath $menuLink -ErrorAction Stop }
        if ($hadFile) { Remove-Leaf $target }
        Remove-Leaf $receipt
        Empty-Folder
        Write-Output 'Managed executable and inbound rules removed. Per-user pairing data stays with the user.'
        return
    }
    if (-not $SourceExe -or -not $ExpectedSha256) { throw 'Provide -SourceExe and its independently verified -ExpectedSha256.' }
    $source = (Get-Item -LiteralPath $SourceExe -Force).FullName
    if ($source -eq $target -or (Verified-Hash $source) -ne $ExpectedSha256) { throw 'Source path or SHA256 mismatch.' }
    $binding = Select-Binding
    $oldMenu = Menu-State
    if ($oldMenu -eq 'Other') { throw 'The Start menu shortcut name is already used.' }
    $firewall = Get-NetFirewallProfile -PolicyStore ActiveStore -Name $binding.Profile
    if ([string]$firewall.Enabled -ne 'True' -or [string]$firewall.AllowLocalFirewallRules -eq 'False' -or
        [string]$firewall.AllowInboundRules -eq 'False') { throw 'The active firewall profile cannot enforce these local rules.' }
    foreach ($spec in $rules) {
        $existing = Owned-Rule $spec.Name 'PersistentStore'
        if ($existing -and -not $old) { throw 'Existing firewall rule has no matching installation receipt.' }
    }
    [IO.Directory]::CreateDirectory($folder) | Out-Null
    $stamp = [Guid]::NewGuid().ToString('N')
    $stage = Join-Path $folder "$stamp.stage"
    $backup = Join-Path $folder "$stamp.previous"
    $nextReceipt = Join-Path $folder "$stamp.receipt"
    $changed = $false
    try {
        if (-not $hadFile -or $old.Sha256 -ne $ExpectedSha256) {
            [IO.File]::Copy($source,$stage,$false)
            if ((Verified-Hash $stage) -ne $ExpectedSha256) { throw 'Staged binary digest mismatch.' }
            if ($hadFile) { [IO.File]::Replace($stage,$target,$backup) } else { [IO.File]::Move($stage,$target) }
            $changed = $true
        }
        if ((Verified-Hash $target) -ne $ExpectedSha256) { throw 'Installed binary digest mismatch.' }
        foreach ($spec in $rules) { Apply-Rule $spec $binding }
        Add-MenuEntry
        $record = [ordered]@{ Product=$group; Sha256=$ExpectedSha256.ToUpperInvariant(); Address=$binding.Address;
            Alias=$binding.Alias; Profile=$binding.Profile; Index=$binding.Index }
        [IO.File]::WriteAllText($nextReceipt,($record | ConvertTo-Json),[Text.UTF8Encoding]::new($false))
        if ($old) { [IO.File]::Replace($nextReceipt,$receipt,"$nextReceipt.old") }
        else { [IO.File]::Move($nextReceipt,$receipt) }
    } catch {
        if ($oldMenu -eq 'Absent' -and (Menu-State) -eq 'Own') { Remove-Item -LiteralPath $menuLink -ErrorAction Stop }
        if ($old) {
            if ($changed -and $hadFile) { [IO.File]::Replace($backup,$target,$stage) }
            if ($changed -and -not $hadFile) { Remove-Leaf $target }
            foreach ($spec in $rules) { Apply-Rule $spec $old }
        } else {
            Delete-OurRules
            if ($changed) { Remove-Leaf $target }
        }
        throw
    } finally {
        foreach ($file in @($stage,$backup,$nextReceipt,"$nextReceipt.old")) { Remove-Leaf $file }
        Empty-Folder
    }
    [pscustomobject]$record
} finally {
    if ($acquired) { $gate.ReleaseMutex() }
    $gate.Dispose()
}
