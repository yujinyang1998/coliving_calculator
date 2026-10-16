"""Extract private display labels locally; never writes names into source code."""
from pathlib import Path
import zipfile
import xml.etree.ElementTree as E
import json
import hashlib
p = Path(__file__).resolve().parents[2]
data = (p / 'Fees calculation (1).xlsx').read_bytes()
ns = {'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
with zipfile.ZipFile(p / 'Fees calculation (1).xlsx') as z:
    ss = [''.join(t.itertext()) for t in E.fromstring(z.read('xl/sharedStrings.xml'))] if 'xl/sharedStrings.xml' in z.namelist() else []
    w = E.fromstring(z.read('xl/workbook.xml'))
    rels = {r.attrib['Id']:r.attrib['Target'] for r in E.fromstring(z.read('xl/_rels/workbook.xml.rels'))}
    out = []
    for i,s in enumerate(w.findall('s:sheets/s:sheet',ns),1):
        t = rels[s.attrib['{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id']]
        tree = E.fromstring(z.read(t.lstrip('/') if t.startswith('/') else 'xl/'+t))
        cells = {}
        for c in tree.findall('.//s:c',ns):
            v = c.find('s:v',ns)
            typ = c.attrib.get('t')
            value = ss[int(v.text)] if typ=='s' and v is not None else ''.join(c.find('s:is',ns).itertext()) if typ=='inlineStr' else ''
            if value: cells[c.attrib['r']] = value
        out.append({'sheet':i,'name':s.attrib['name'],'text':cells})
    (p/'.private/verification/workbook-labels.json').write_text(json.dumps({'sha256':hashlib.sha256(data).hexdigest(),'sheets':out},ensure_ascii=False,indent=2),encoding='utf-8')
    print('Private worksheet labels extracted:', len(out))