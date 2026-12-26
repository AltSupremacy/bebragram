"""Copies the extensions of BebraGram for Windows into the web version: python dev/syncBebra.py"""
from pathlib import Path

WINDOWS = Path('C:/TBuild/MyAyuGram/extensions')
WEB = Path(__file__).resolve().parent.parent
MOBILE_CSS = (
    '\t@media (pointer: coarse) { input[type=text] { font-size: 16px } '
    'footer { padding-bottom: calc(12px + env(safe-area-inset-bottom)) } }\n</style>'
)

for name in ('chistka-chatov', 'sortirovschik'):
    code = (WINDOWS / name / 'main.js').read_text(encoding='utf-8')
    (WEB / f'src/bebra/extensions/{name}.js').write_text(
        '// Same code as in BebraGram for Windows, see dev/syncBebra.py\n'
        f'export default function start(bebra) {{\n{code}}}\n', encoding='utf-8', newline='\n')
    page = (WINDOWS / name / 'page.html').read_text(encoding='utf-8')
    page = page.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="viewport" '
                        'content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">')
    page = page.replace('<script>', '<script src="../bridge.js"></script>\n<script>', 1)
    page = page.replace('</style>', MOBILE_CSS, 1)
    (WEB / f'public/bebra/{name}/page.html').write_text(page, encoding='utf-8', newline='\n')
