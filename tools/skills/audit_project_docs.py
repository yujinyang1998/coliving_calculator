"""Read-only Markdown inventory and product-direction consistency checks."""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
EXCLUDE = {'node_modules', '.git', '.private', '.wrangler', 'dist', 'unpackage', '.playwright-mcp'}

def main():
    files = [p for p in ROOT.rglob('*.md') if not EXCLUDE.intersection(p.relative_to(ROOT).parts)]
    patterns = re.compile(r'wechat|mini.program|sixteen|16.table|payment|no .*implemented|no .*exist|planning documentation only', re.I)
    for path in sorted(files):
        text = path.read_text(encoding='utf-8')
        matches = [(i, line) for i, line in enumerate(text.splitlines(), 1) if patterns.search(line)]
        print(f'{path.relative_to(ROOT)}: {len(text.splitlines())} lines, {len(matches)} review matches')
        if path == ROOT / 'README.md' or path.parent == ROOT / 'docs' or path.parent.name == 'coliving-architecture':
            for i, line in matches:
                print(f'  {i}: {line}')
    print(f'Read {len(files)} Markdown files; generated/private/vendor dependency directories excluded.')

if __name__ == '__main__':
    main()