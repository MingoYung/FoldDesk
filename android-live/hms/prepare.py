"""Build the optional Android Push Kit variant from checked artifacts, offline.

No service key, agconnect-services.json or signing material is needed here.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import xml.etree.ElementTree as ET
import zipfile

HERE = Path(__file__).resolve().parent
NS = 'http://schemas.android.com/apk/res/android'
A = '{' + NS + '}'
ET.register_namespace('android', NS)


def put(root, name, data):
    dest = (root / name).resolve()
    if not dest.is_relative_to(root) or (dest.exists() and dest.read_bytes() != data):
        raise ValueError('invalid path or conflicting Android resource')
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open('xb') as stream:
            stream.write(data)


def insert(parent, node):
    name = node.get(A + 'name')
    for old in parent.findall(node.tag):
        if name and old.get(A + 'name') == name:
            if old.attrib != node.attrib or len(old) or len(node):
                raise ValueError('conflicting manifest declaration: ' + name)
            return
    parent.append(node)


def component(app, kind, name, action, exported):
    node = ET.SubElement(app, kind, {A+'name': name, A+'exported': exported})
    intent = ET.SubElement(node, 'intent-filter')
    ET.SubElement(intent, 'action', {A+'name': action})
    if kind == 'activity':
        node.set(A+'noHistory', 'true')
        node.set(A+'excludeFromRecents', 'true')
        ET.SubElement(intent, 'category', {A+'name': 'android.intent.category.DEFAULT'})


def prepare(repo, dest, app_id, cp_id):
    root = ET.parse(HERE.parent / 'AndroidManifest.xml').getroot()
    package = root.attrib['package']
    if package != 'cn.folddesk.live':
        raise ValueError('unexpected Android package')
    app = root.find('application')
    queries = root.find('queries')
    if queries is None:
        queries = ET.SubElement(root, 'queries')
    dest = dest.resolve()
    dest.mkdir()
    packages = []
    for gav, ext, digest in json.loads((HERE / 'maven.lock.json').read_text('utf-8')):
        _, artifact, version = gav.split(':')
        src = repo / (artifact + '-' + version + '.' + ext)
        data = src.read_bytes()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError('SDK hash mismatch: ' + artifact)
        jar_name = 'lib/' + artifact + '.jar'
        if ext == 'jar':
            put(dest, jar_name, data)
            continue
        import io
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            manifest = ET.fromstring(archive.read('AndroidManifest.xml').decode().replace(
                '${applicationId}', package))
            packages.append(manifest.attrib['package'])
            for node in manifest:
                if node.tag == 'uses-sdk':
                    continue
                if node.tag in ('application', 'queries'):
                    for item in node:
                        insert(app if node.tag == 'application' else queries, item)
                elif node.tag in ('permission', 'uses-permission'):
                    insert(root, node)
                else:
                    raise ValueError('unhandled manifest tag ' + node.tag)
            put(dest, jar_name, archive.read('classes.jar'))
            for entry in archive.infolist():
                name = entry.filename
                if entry.is_dir():
                    continue
                if name.startswith('res/'):
                    put(dest, 'res/' + artifact + '/' + name[4:], archive.read(entry))
                elif name.startswith('assets/'):
                    put(dest, name, archive.read(entry))
                elif name.startswith(('libs/', 'jni/')):
                    raise ValueError('unhandled library in ' + artifact)

    meta = {'com.huawei.hms.client.appid': 'appid=' + app_id,
            'push_kit_auto_init_enabled': 'false'}
    if cp_id:
        meta['com.huawei.hms.client.cpid'] = 'cpid=' + cp_id
    for key, value in meta.items():
        insert(app, ET.Element('meta-data', {A+'name': key, A+'value': value}))
    component(app, 'service', package+'.HmsTokenService',
              'com.huawei.push.action.MESSAGING_EVENT', 'false')
    component(app, 'activity', package+'.HmsInbox', package+'.PUSH_INBOX', 'true')
    root.remove(app)
    root.append(app)
    ET.indent(root)
    xml = ET.tostring(root, encoding='utf-8', xml_declaration=True)
    if b'${' in xml:
        raise ValueError('unresolved manifest placeholder')
    put(dest, 'AndroidManifest.xml', xml)
    put(dest, 'packages.txt', ':'.join(dict.fromkeys(packages)).encode())
    put(dest, 'src/PushIds.java', ('package ' + package + ';\nfinal class PushIds {'
        'static final String APP="' + app_id + '",CP="' + cp_id + '";}\n').encode())
    print('HMS stage:', len(packages), 'Android libraries, manifest merged')


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('--repository', required=True, type=Path)
    cli.add_argument('--out', required=True, type=Path)
    cli.add_argument('--app-id', required=True)
    cli.add_argument('--cp-id', default='')
    args = cli.parse_args()
    for value in [args.app_id] + ([args.cp_id] if args.cp_id else []):
        if not re.fullmatch(r'[0-9]{5,32}', value):
            cli.error('expected numeric public project IDs')
    prepare(args.repository, args.out, args.app_id, args.cp_id)
