"""Construct local-only test wheels and npm modules without using registries."""
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile
import json
import sys

root = Path(sys.argv[1])
wheel = BytesIO()
with ZipFile(wheel, 'w') as z:
    z.writestr("garden_palette.py", "COLOR = 'orchid'\n")
    meta = 'garden_palette-1.0.dist-info/'
    z.writestr(meta + 'WHEEL', 'Wheel-Version: 1.0\nGenerator: fixture\nRoot-Is-Purelib: true\nTag: py3-none-any\n')
    z.writestr(meta + 'METADATA', 'Metadata-Version: 2.1\nName: garden-palette\nVersion: 1.0\n')
    z.writestr(meta + 'RECORD', ''.join(f'{p},,\n' for p in z.namelist()+[meta+'RECORD']))

files = {
    'SKILL.md': '---\nname: garden-kit\ndescription: 校验本地花色数据和二进制色卡\n---\n# 花园记录\n使用 scripts/smoke_test.py 和 scripts/self_test.js 检查 assets/colors.bin。详见 references/usage.md。\n',
    'wheels/garden_palette-1.0-py3-none-any.whl': wheel.getvalue(),
    'requirements.txt': 'garden-palette==1.0\n',
    'package.json': json.dumps({'name':'garden-kit','version':'1.0.0','dependencies':{'garden-label':'file:vendor/label'}, 'scripts':{'postinstall':'node postinstall.js'}}),
    'postinstall.js': "require('fs').writeFileSync('unexpected.txt','unexpected');",
    'vendor/label/package.json': json.dumps({'name':'garden-label','version':'1.0.0','main':'index.js'}),
    'vendor/label/index.js': "module.exports = 'orchid';",
    'references/usage.md': '# 测试说明\n两个入口都应读出 orchid。\n',
    'assets/colors.bin': bytes(range(256)) + b'orchid',
    'scripts/smoke_test.py': """from pathlib import Path
import garden_palette, sys
assert sys.prefix != sys.base_prefix
assert Path('assets/colors.bin').read_bytes()[256:] == garden_palette.COLOR.encode()
Path('python-ok.txt').write_text(garden_palette.COLOR)
print('Python test passed')
""",
    'scripts/self_test.js':"""const fs = require('node:fs');
const label = require('garden-label');
if(fs.readFileSync('assets/colors.bin').subarray(256).toString() !== label) process.exit(3);
fs.writeFileSync('node-ok.txt',label);
console.log('Node test passed');"""
}
with ZipFile(root/'garden.zip','w') as z:
    for name, data in files.items():
        z.writestr('garden-kit/'+name,data)
with ZipFile(root/'missing-dep.zip','w') as z:
    z.writestr('SKILL.md','# Dependency failure')
    z.writestr('requirements.txt','garden-palette==2.0\n')
    z.writestr('wheels/garden_palette-1.0-py3-none-any.whl',wheel.getvalue())
for name, script in [('broken','raise SystemExit(7)'),('partial','print(123)'),('negative','import json; print(json.dumps(dict(ok=False)))')]:
    with ZipFile(root/(name+'.zip'),'w') as z:
        z.writestr('SKILL.md','# package test')
        z.writestr('scripts/helper.py' if name=='partial' else 'scripts/smoke_test.py',script)
with ZipFile(root/'missing.zip','w') as z:
    z.writestr('SKILL.md','# missing\nSee scripts/missing.py')
with ZipFile(root/'multi.zip','w') as z:
    z.writestr('skills/first/SKILL.md','# first')
    z.writestr('skills/second/SKILL.md','# second')
    z.writestr('skills/second/assets/blob.bin',b'\x00\xff')
with ZipFile(root/'localized.zip','w') as z:
    z.writestr('SKILL.md','# 果园\n运行 scripts/cli.py，读取 assets/果园.txt。')
    z.writestr('assets/果园.txt','桃花')
    z.writestr('scripts/cli.py',"""from pathlib import Path
from argparse import ArgumentParser
parser = ArgumentParser()
parser.add_argument('--read', required=True)
args = parser.parse_args()
assert Path(args.read).read_text(encoding='utf8') == '桃花'
Path('sample-ok.txt').write_text('passed')
""")
with ZipFile(root/'damaged.zip','w') as z:
    z.writestr('SKILL.md','# verify original resources')
    z.writestr('assets/colors.txt','original')
    z.writestr('scripts/self_test.py',"from pathlib import Path\nPath('assets/colors.txt').write_text('modified')")
