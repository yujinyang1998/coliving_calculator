"""Local PDF text extraction only; all content remains in ignored private storage."""
import io
import json
import zipfile
from pathlib import Path
from pdfminer.high_level import extract_text

ROOT = Path(__file__).resolve().parents[2]
out = ROOT / '.private/verification/pdf-text'
out.mkdir(parents=True, exist_ok=True)
results = []
with zipfile.ZipFile(ROOT / 'lakeGrande.zip') as archive:
    for index, entry in enumerate(archive.infolist()):
        if not entry.filename.lower().endswith('.pdf'):
            continue
        try:
            text = extract_text(io.BytesIO(archive.read(entry)))
            (out / f'{index:03}.txt').write_text(text, encoding='utf-8')
            results.append({'index': index, 'characters': len(text.strip()), 'status': 'extracted' if text.strip() else 'needs-ocr'})
        except Exception as error:
            results.append({'index': index, 'status': 'failed', 'error_type': type(error).__name__})
(out / 'inventory.json').write_text(json.dumps(results, indent=2), encoding='utf-8')
print(json.dumps(results))
print('Extraction only: no visual verification or bill-to-workbook reconciliation claimed.')