"""Offline skill structure, integrity, local-link and Python syntax checks."""
import ast
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SKILLS = ROOT / '.cline' / 'skills'
CUSTOM = {'coliving-architecture', 'household-security-review', 'database-change-review', 'billing-fixture-verification'}

def main():
    manifest = json.loads((ROOT / '.cline' / 'skills-lock.json').read_text(encoding='utf-8'))
    expected = CUSTOM | {e['name'] for e in manifest}
    actual = {p.parent.name for p in SKILLS.glob('*/SKILL.md')}
    assert actual == expected, (actual, expected)
    checked = 0
    links = []
    for entry in manifest:
        base = SKILLS / entry['name']
        assert len(entry['commit']) == 40
        assert (base / 'LICENSE').is_file() and (base / 'PROVENANCE.md').is_file()
        for rel, digest in entry['files'].items():
            assert hashlib.sha256((base / rel).read_bytes()).hexdigest() == digest, str(base / rel)
            checked += 1
    for skill in SKILLS.glob('*/SKILL.md'):
        text = skill.read_text(encoding='utf-8')
        assert text.startswith('---\n')
        header = text.split('---', 2)[1]
        assert re.search(r'^name: ' + re.escape(skill.parent.name) + r'$', header, re.M)
        assert re.search(r'^description: .+', header, re.M)
        assert 'allowed-tools:' not in header
        for target in re.findall(r'\[[^\]]*\]\(([^)]+)\)', text):
            if re.match(r'^[a-z]+:', target) or target.startswith('#'):
                continue
            target = target.split('#')[0]
            if target and not (skill.parent / target).exists():
                links.append((str(skill), target))
    assert not links, links
    scripts = list(SKILLS.rglob('*.py'))
    scripts.extend((ROOT / 'tools' / 'skills').glob('*.py'))
    for script in scripts:
        ast.parse(script.read_text(encoding='utf-8'), filename=str(script))
    print(f'PASS: {len(actual)} skills; {checked} pinned files; local SKILL links resolve; {len(scripts)} Python scripts parse.')
    print('No upstream scripts executed; runtime dependencies, Cline activation and audit efficacy are not certified by these checks.')

if __name__ == '__main__':
    main()