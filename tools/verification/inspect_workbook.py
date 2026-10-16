"""Read XLSX XML locally without executing formulas or disclosing cell text."""
import hashlib
import io
import json
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
NS = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}

def inspect(data):
    with zipfile.ZipFile(io.BytesIO(data)) as book:
        sheets = ET.fromstring(book.read('xl/workbook.xml')).findall('s:sheets/s:sheet', NS)
        rels = {r.attrib['Id']: r.attrib['Target'] for r in ET.fromstring(book.read('xl/_rels/workbook.xml.rels'))}
        result = []
        for i, sheet in enumerate(sheets):
            rid = sheet.attrib['{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id']
            target = rels[rid]
            path = target.lstrip('/') if target.startswith('/') else 'xl/' + target
            tree = ET.fromstring(book.read(path))
            cells = {}
            for cell in tree.findall('.//s:sheetData/s:row/s:c', NS):
                formula, value = cell.find('s:f', NS), cell.find('s:v', NS)
                if formula is not None or cell.attrib.get('t', 'n') == 'n':
                    cells[cell.attrib['r']] = {'formula': formula.text if formula is not None else None,
                                              'formula_attributes': dict(formula.attrib) if formula is not None else {},
                                              'value': value.text if value is not None else None}
            result.append({'sheet': i + 1, 'cells': cells,
                           'merged': [m.attrib['ref'] for m in tree.findall('.//s:mergeCell', NS)]})
        return {'sha256': hashlib.sha256(data).hexdigest(), 'sheets': result}

def main():
    output = ROOT / '.private' / 'verification'
    output.mkdir(parents=True, exist_ok=True)
    report = inspect((ROOT / 'Fees calculation (1).xlsx').read_bytes())
    (output / 'workbook.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print('Workbook sheets:', len(report['sheets']))
    for sheet in report['sheets']:
        formulas = {k: v for k, v in sheet['cells'].items() if v['formula'] or v['formula_attributes']}
        print('Sheet', sheet['sheet'], 'formulas:', json.dumps(formulas))
    with zipfile.ZipFile(ROOT / 'lakeGrande.zip') as archive:
        entries = []
        for index, entry in enumerate(archive.infolist()):
            if entry.is_dir():
                continue
            data = archive.read(entry)
            entries.append({'index': index, 'extension': Path(entry.filename).suffix.lower(),
                            'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()})
            if entry.filename.lower().endswith('.xlsx'):
                other = inspect(data)
                (output / f'archive-workbook-{index}.json').write_text(json.dumps(other, indent=2), encoding='utf-8')
                print('Archive workbook same bytes:', other['sha256'] == report['sha256'])
        (output / 'archive.json').write_text(json.dumps(entries, indent=2), encoding='utf-8')
        print('Archive file count:', len(entries))

if __name__ == '__main__':
    main()