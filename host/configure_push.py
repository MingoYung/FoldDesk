"""Provision an optional Windows-only project. Never put the secret on a command line."""
import argparse
from dataclasses import asdict, replace
import getpass
import json
import os
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory
import warnings

from direct_identity import protect
from huawei_push import Project, config_path, load_project


def provision(folder, project):
    folder = Path(folder).absolute()
    if not folder.is_dir() or folder.resolve() != folder:
        raise ValueError('expected an existing local host directory')
    dest = config_path(folder)
    if dest.exists():
        raise FileExistsError('push project already configured')
    raw = json.dumps(asdict(project), separators=(',', ':')).encode('ascii')
    sealed = protect(raw)
    if protect(sealed, decrypt=True) != raw:
        raise ValueError('could not verify protected configuration')
    with NamedTemporaryFile(dir=folder, delete=False) as tmp:
        tmp.write(sealed)
        tmp.flush()
        os.fsync(tmp.fileno())
    try:
        # Windows rename never replaces another configuration.
        os.rename(tmp.name, dest)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def set_work_approval(folder, app, approved):
    """Change only this app's WORK setting, after checking Huawei's review result."""
    folder = Path(folder).absolute()
    dest = config_path(folder)
    if folder.resolve() != folder or dest.resolve() != dest or type(approved) is not bool:
        raise ValueError('invalid approval input')
    current = load_project(folder)
    if current is None or current.app != app:
        raise ValueError('no matching app')
    if approved == current.work_approved:
        return
    updated = replace(current, work_approved=approved)
    with TemporaryDirectory(dir=folder) as stage:
        provision(stage, updated)
        if load_project(stage) != updated or load_project(folder) != current:
            raise ValueError('configuration changed')
        os.replace(config_path(stage), dest)


def main():
    cli = argparse.ArgumentParser(description='Fold Desk · 配置 Android 华为推送')
    cli.add_argument('--folder', type=Path, required=True)
    cli.add_argument('--work-approval', choices=['on', 'off'],
                     help='仅在华为已批准工作事项提醒后设为 on，撤销后设为 off')
    args = cli.parse_args()
    folder = args.folder
    if os.name != 'nt' or not sys.stdin.isatty():
        cli.error('请在运行 Fold Desk 的 Windows 账户下用本机交互终端配置')
    if args.work_approval and (folder / 'identity.dpapi').is_file():
        set_work_approval(folder, input('Android APP ID > ').strip(), args.work_approval == 'on')
        print('已更新本应用的工作事项提醒分类。下次启动主机时生效。')
        return
    if not (folder / 'identity.dpapi').is_file() or config_path(folder).exists():
        cli.error('请选择原主机数据目录，已有推送配置不会被覆盖')
    app = input('Android APP ID > ').strip()
    client = input('OAuth Client ID > ').strip()
    with warnings.catch_warnings():
        warnings.simplefilter('error', getpass.GetPassWarning)
        project = Project(app, client, getpass.getpass('OAuth Client Secret > '))
    provision(folder, project)
    print('推送配置已由 Windows 加密保存。下次正常启动主机时读取。')


if __name__ == '__main__':
    try:
        main()
    except (Exception, KeyboardInterrupt):
        sys.exit('推送配置未完成，请核对主机目录和项目配置。')
