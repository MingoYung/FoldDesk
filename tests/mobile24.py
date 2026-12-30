"""Offline regression checks against the page actually shipped inside a signed APK.
Run from the project with the project's usual Node and Python test dependencies.
No phone or live endpoint is used. Screenshots are written to a new test directory.
"""
from pathlib import Path
import argparse,hashlib,shutil,subprocess,sys,tempfile,zipfile
root=Path(__file__).resolve().parents[1]

def main():
    cli=argparse.ArgumentParser()
    cli.add_argument("apk",type=Path)
    cli.add_argument("--out",type=Path,required=True)
    args=cli.parse_args()
    out=args.out.resolve()
    out.mkdir(parents=True,exist_ok=False)
    with zipfile.ZipFile(args.apk) as archive:
        assert archive.testzip() is None
        content=archive.read('assets/live.html')
    page=out/'live.html'
    page.write_bytes(content)
    with tempfile.TemporaryDirectory() as tmp:
        rebuilt=Path(tmp)/'live.html'
        subprocess.run(['node','android/bundle.cjs','--live','--site','site','--out',rebuilt],cwd=root,check=True)
        assert rebuilt.read_bytes()==content,'APK contains a different bundle'
    print('PASS APK bundle SHA-256',hashlib.sha256(content).hexdigest(),flush=True)
    for ui in ('live-panel.js','live-panel.css','live-notice.js','live-controller.js','live-rtc.js'):
        assert (root/'site'/ui).read_bytes()==(root/'ui'/ui).read_bytes(),ui
    # phone22 checks the companion desktop's pause/resume indicators.
    shutil.copytree(root/'desktop/ui',out/'payload/ui')
    # Do not test backspace alone. English composition, Pinyin, direct edits,
    # phone controls, notification receipt, microphone and paste all share the view.
    for case in ('stability25','english24','ime_orientation','phone23','phone21','phone22','picture22'):
        command=['node','tests/'+case+'.cjs',page]
        if case=='picture22':
            command.append(sys.executable)
        subprocess.run(command,check=True,cwd=root)
    print('PASS all seven mobile regression suites',flush=True)
if __name__=='__main__':main()
