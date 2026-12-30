"""Build the self-contained x64 Windows Installer with CPython 3.12's Windows MSI API."""
import argparse
import ctypes
from ctypes import wintypes
from pathlib import Path
import uuid
import msilib as m
from msilib import schema, sequence

VERSION='0.6.34'
UPGRADE='{F16E2568-99F2-4190-A13E-9E5F433027D7}'

def guid(key):
    return '{'+str(uuid.uuid5(uuid.UUID(UPGRADE.strip('{}')),key)).upper()+'}'

# Major upgrades need a new product identity for every version. The upgrade
# family and the component identities below must stay stable across releases.
PRODUCT=guid('product:'+VERSION)


def binary_version(path):
    if path.suffix.lower() not in ('.exe', '.dll'):
        return None
    # Matching the installed PE version lets Windows Installer restore unchanged vendor DLLs during a major upgrade.
    text = ctypes.create_unicode_buffer(64)
    length = wintypes.DWORD(len(text))
    read_version = ctypes.windll.msi.MsiGetFileVersionW
    read_version.argtypes = [wintypes.LPCWSTR, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD),
                             wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    read_version.restype = wintypes.UINT
    status = read_version(str(path), text, ctypes.byref(length), None, None)
    if status==1006 and path.name=="MttVDD.dll":
        import hashlib
        if hashlib.sha256(path.read_bytes()).hexdigest()=='b0e39e6ea01171f1dca7b047d09100400f40883ce6a4fe1b37eb80ac095d7828':
            # Signed vendor release is unversioned. Use ordinary MSI data-file semantics.
            return None
    if status or not text.value:
        raise ValueError(f'Cannot read Windows Installer file version from {path.name} ({status})')
    return text.value

def build(payload, output):
    db=m.init_database(str(output),schema,'Fold Desk',PRODUCT,VERSION,'Fold Desk')
    m.add_tables(db,sequence)
    def add(name,rows):m.add_data(db,name,rows)
    def query(sql):
        v=db.OpenView(sql);v.Execute(None);v.Close()
    add('Property', [('ALLUSERS','1'),('UpgradeCode',UPGRADE),('ARPPRODUCTICON','FoldDesk.ico'),
                     ('ARPNOMODIFY','1'),('REBOOT','ReallySuppress'),('MSIRESTARTMANAGERCONTROL','Disable'),
                     ('SecureCustomProperties','OLDFOLDDESK;NEWERFOLDDESK;PRIORFOLDSTART')])
    add('RegLocator',[('PriorStart',1,'Software\\Microsoft\\Windows\\CurrentVersion\\Run','Fold Desk',18)])
    add('AppSearch',[('PRIORFOLDSTART','PriorStart')])
    add('Upgrade',[(UPGRADE,None,VERSION,None,0,None,'OLDFOLDDESK'),(UPGRADE,VERSION,None,None,2,None,'NEWERFOLDDESK')])
    query("UPDATE InstallExecuteSequence SET Sequence=1510 WHERE Action='RemoveExistingProducts'")
    for table in ('InstallExecuteSequence','InstallUISequence'):
        query("UPDATE "+table+" SET Sequence=490 WHERE Action='LaunchConditions'")
    add('LaunchCondition',[('VersionNT64 >= 1000 OR (VersionNT64 >= 603 AND MsiNTProductType >= 1)','Fold Desk requires 64-bit Windows 10 or 11.'),
                           ('NOT NEWERFOLDDESK','A newer Fold Desk version is already installed.')])
    add('Directory',[('TARGETDIR',None,'SourceDir'),('ProgramFiles64Folder','TARGETDIR','.'),
                    ('INSTALLDIR','ProgramFiles64Folder','FoldDesk'),('DesktopFolder','TARGETDIR','.'),
                    ('ProgramMenuFolder','TARGETDIR','.')])
    add('Feature',[('Complete',None,'Fold Desk','Fold Desk desktop and media host',1,1,'INSTALLDIR',0)])
    icon=Path(__file__).resolve().parents[1]/'Fold Desk.ico'
    add('Icon',[('FoldDesk.ico',m.Binary(str(icon)))])
    paths={'':'INSTALLDIR'}
    cab=m.CAB('payload.cab')
    maincomp=None;mainfile=None;setupfile=None;screenfile=None
    for path in sorted(p for p in payload.rglob('*') if p.is_file()):
        relative=path.relative_to(payload)
        rel=relative.as_posix()
        relfolder=''
        for n,part in enumerate(relative.parts[:-1]):
            parent=paths[relfolder];relfolder='/'.join(relative.parts[:n+1])
            if relfolder not in paths:
                ident='D_'+uuid.uuid5(uuid.NAMESPACE_URL,relfolder).hex[:18]
                add('Directory',[(ident,parent,part)])
                paths[relfolder]=ident
        suffix=uuid.uuid5(uuid.NAMESPACE_URL,rel).hex[:20]
        f='F_'+suffix;c='C_'+suffix;idx,_=cab.append(str(path),path.name,f)
        filever=binary_version(path)
        add('Component',[(c,guid(rel),paths[relfolder],256,None,f)])
        add('FeatureComponents',[('Complete',c)])
        add('File',[(f,c,path.name,path.stat().st_size,filever,None,512,idx)])
        if rel=='Fold Desk.exe':maincomp=c;mainfile=f
        if rel=='Fold Desk Setup Tasks.exe':setupfile=f
        if rel=='FoldDeskDisplay.exe':screenfile=f
    if not maincomp or not setupfile or not screenfile:raise ValueError('Incomplete application payload')
    for dest,label in [('ProgramMenuFolder','Menu'),('DesktopFolder','Desktop')]:
        add('Shortcut',[(label,dest,'Fold Desk',maincomp,'[INSTALLDIR]Fold Desk.exe',None,'Fold Desk',None,'FoldDesk.ico',0,1,'INSTALLDIR')])
    add('Component',[('UserStartup',guid('startup'),'INSTALLDIR',260,'NOT OLDFOLDDESK OR PRIORFOLDSTART','AutoRun')])
    add('FeatureComponents',[('Complete','UserStartup')])
    add('Registry',[('AutoRun',1,'Software\\Microsoft\\Windows\\CurrentVersion\\Run','Fold Desk','"[INSTALLDIR]Fold Desk.exe" --tray','UserStartup')])
    # Type 18 runs only our installed helper. Deferred system context is limited to the two named firewall rules and the shared WebView2 runtime.
    install='NOT (REMOVE~="ALL")'
    remove='REMOVE~="ALL" AND NOT UPGRADINGPRODUCTCODE'
    add('CustomAction',[('CloseTray',18+64,mainfile,'--exit'),('OpenTray',18+192,mainfile,'--tray')])
    add('InstallExecuteSequence',[('CloseTray','Installed AND REMOVE~="ALL"',1450),
                                   ('OpenTray','NOT Installed AND NOT REMOVE AND UILevel >= 4',6690)])
    add('CustomAction',[('ReleaseDisplay',18+3072+64,screenfile,'--cleanup')])
    add('InstallExecuteSequence',[('ReleaseDisplay',remove,3040)])
    for name,arg,flags,position,condition in [
        ('EnsureWebView','--runtime',3072,4020,install),('UndoNewRules','--remove-rules',3328,4030,'NOT Installed AND NOT OLDFOLDDESK'),
        ('ApplyRules','--install-rules',3072,4040,install+' AND NOT OLDFOLDDESK'),('RestoreRules','--install-rules',3328,3020,remove),
        ('RemoveRules','--remove-rules',3072,3030,remove),
        ('AdoptLegacy','--adopt-legacy',3584+64,4050,install)]:
        add('CustomAction',[(name,18+flags,setupfile,arg)])
        add('InstallExecuteSequence',[(name,condition,position)])
    cab.commit(db);db.Commit()
    print(output,output.stat().st_size)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('payload',type=Path);parser.add_argument('msi',type=Path)
    a=parser.parse_args()
    build(a.payload.resolve(strict=True),a.msi.resolve())

