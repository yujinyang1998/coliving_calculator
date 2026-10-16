import importlib.util
import json
from pathlib import Path

root = Path(__file__).resolve().parents[2]
report = json.loads((root / '.private/verification/workbook.json').read_text())
base = report['sheets'][0]['cells']
for sheet in report['sheets']:
    changes = {k: c['formula'] for k, c in sheet['cells'].items()
               if c['formula'] and c['formula'] != base.get(k, {}).get('formula')}
    print('Sheet', sheet['sheet'], 'formula changes:', changes)
print('Available local extractors:', {m: importlib.util.find_spec(m) is not None for m in ['pdfminer', 'pypdf', 'openpyxl']})
print('Sheet 9 gas source cell:', report['sheets'][8]['cells'].get('F9'))