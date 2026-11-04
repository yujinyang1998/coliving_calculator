const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1103-1593-0_26.1103.1593.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');
const python=process.env.PYTHON_EXECUTABLE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1103-1593-0_26.1103.1593.0_x64__3k8sg7r9htsxt/dependencies/python/python.exe';

// Check actual downloaded XLSX bytes independently of the authoring runtime.
// This prototype check does not verify native Excel validation interactions,
// production parsing, authenticated imports, durable storage or payment E2E.
const parser=String.raw`
import io,json,posixpath,re,sys,zipfile,xml.etree.ElementTree as E
z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
n={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main','r':'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}
rel_ns='{http://schemas.openxmlformats.org/package/2006/relationships}'
def rels(base):
 f=posixpath.join(posixpath.dirname(base),'_rels',posixpath.basename(base)+'.rels')
 if f not in z.namelist(): return {}
 return {r.attrib['Id']:posixpath.normpath(r.attrib['Target'].lstrip('/') if r.attrib['Target'].startswith('/') else posixpath.join(posixpath.dirname(base),r.attrib['Target'])) for r in E.fromstring(z.read(f))}
shared=[]
if 'xl/sharedStrings.xml' in z.namelist(): shared=[''.join(s.itertext()) for s in E.fromstring(z.read('xl/sharedStrings.xml'))]
styles=E.fromstring(z.read('xl/styles.xml'))
formats={int(x.attrib['numFmtId']):x.attrib['formatCode'] for x in styles.findall('s:numFmts/s:numFmt',n)}
builtin={14:'mm-dd-yy',15:'d-mmm-yy',16:'d-mmm',17:'mmm-yy',22:'m/d/yy h:mm'}
cell_formats=[formats.get(int(x.attrib.get('numFmtId','0')),builtin.get(int(x.attrib.get('numFmtId','0')),'')) for x in styles.findall('s:cellXfs/s:xf',n)]
def col(t):
 v=0
 for c in t:v=v*26+ord(c)-64
 return v
def coordinate(t):
 m=re.fullmatch(r'\$?([A-Z]+)\$?(\d+)',t);return (col(m[1]),int(m[2]))
def within(address,bounds):
 bits=bounds.split(':');a=coordinate(bits[0]);b=coordinate(bits[-1]);p=coordinate(address)
 return a[0]<=p[0]<=b[0] and a[1]<=p[1]<=b[1]
book=E.fromstring(z.read('xl/workbook.xml'));references=rels('xl/workbook.xml');result=[]
for entry in book.findall('s:sheets/s:sheet',n):
 file=references[entry.attrib['{'+n['r']+'}id']];root=E.fromstring(z.read(file));cells={}
 for c in root.findall('s:sheetData/s:row/s:c',n):
  t=c.attrib.get('t','');v=c.find('s:v',n);value=v.text if v is not None else None
  if t=='s' and value is not None:value=shared[int(value)]
  if t=='inlineStr':value=''.join(c.find('s:is',n).itertext())
  if t not in ['s','inlineStr','str'] and value not in [None,'']:
   try:value=float(value);value=int(value) if value.is_integer() else value
   except ValueError:pass
  f=c.find('s:f',n);style=int(c.attrib.get('s','0'))
  cells[c.attrib['r']]={'value':value,'format':cell_formats[style] if style<len(cell_formats) else '',**({'formula':f.text} if f is not None else {})}
 links=rels(file);tables=[]
 for part in root.findall('s:tableParts/s:tablePart',n):
  table=E.fromstring(z.read(links[part.attrib['{'+n['r']+'}id']]));bounds=table.attrib['ref'];header=int(re.search(r'\d+',bounds).group());data={a:c['value'] for a,c in cells.items() if within(a,bounds) and coordinate(a)[1]>header and c['value'] not in [None,'']}
  tables.append({'name':table.attrib.get('name'),'ref':bounds,'headers':[c.attrib['name'] for c in table.findall('s:tableColumns/s:tableColumn',n)],'autofilter':table.find('s:autoFilter',n) is not None,'bodyNonempty':data})
 validations=[{**v.attrib,'formula1':v.findtext('s:formula1',default='',namespaces=n),'formula2':v.findtext('s:formula2',default='',namespaces=n)} for v in root.findall('s:dataValidations/s:dataValidation',n)]
 panes=[p.attrib for p in root.findall('s:sheetViews/s:sheetView/s:pane',n)]
 result.append({'name':entry.attrib['name'],'cells':cells,'tables':tables,'validations':validations,'panes':panes})
print(json.dumps(result))
`;
const categories=['Electricity','Water','Gas','Refuse','Internet'];
function inspect(buffer){
 assert.equal(buffer.subarray(0,2).toString(),'PK','A template must be a genuine ZIP-based Excel workbook');
 const checked=spawnSync(python,['-c',parser],{input:buffer,encoding:'utf8',maxBuffer:4*1024*1024});
 assert.equal(checked.status,0,checked.stderr);return JSON.parse(checked.stdout);
}
function coord(address){const [,letters,row]=address.replaceAll('$','').match(/^([A-Z]+)(\d+)$/);return {col:[...letters].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0),row:Number(row)};}
function covers(validation,address){const p=coord(address);return (validation.sqref||'').split(/\s+/).some(range=>{const points=range.split(':').map(coord),a=points[0],b=points.at(-1);return p.col>=a.col&&p.col<=b.col&&p.row>=a.row&&p.row<=b.row;});}
function validationFor(sheet,address,type){const result=sheet.validations.find(value=>value.type===type&&covers(value,address));assert.ok(result,`${sheet.name}!${address} needs ${type} validation`);return result;}
function listValues(validation){let value=validation.formula1.trim().replace(/^=/,'');assert.ok(value.startsWith('"')&&value.endsWith('"'),'Expected an inspectable inline selection list');return value.slice(1,-1).split(',');}
function dateInput(sheet,address){const value=sheet.cells[address];assert.ok(value,`${sheet.name}!${address} must be a formatted input`);assert.equal(value.value??null,null,`${sheet.name}!${address} must start blank`);assert.match(value.format,/y/i,`${sheet.name}!${address} must show its year`);assert.match(value.format,/d/i);validationFor(sheet,address,'date');}
function positiveAmount(sheet,address,{zeroAllowed=false}={}){const rule=validationFor(sheet,address,'decimal');assert.ok((zeroAllowed?['greaterThanOrEqual','greaterThan','between']:['greaterThan','between']).includes(rule.operator),`${sheet.name}!${address} needs ${zeroAllowed?'nonnegative':'positive'} amount validation`);assert.ok(Number(rule.formula1)>=0);}
function checkWorkbook(buffer,route){
 const sheets=inspect(buffer),expected=route==='balances'?['Starting balances']:['Bills','Attendance','Recorded shares','Starting balances'];
 const manifest=JSON.parse(fs.readFileSync(path.join(__dirname,'template-source','template-manifest.json'),'utf8')).workbooks.find(book=>book.filename===(route==='balances'?'starting-balances.xlsx':'past-records.xlsx'));
 const bodyStart=sheet=>coord(sheet.tables[0].ref.split(':')[0]).row+1,bodyEnd=sheet=>coord(sheet.tables[0].ref.split(':').at(-1)).row;
 assert.deepEqual(sheets.map(sheet=>sheet.name),expected);
 for(const sheet of sheets){
  assert.equal(sheet.tables.length,1,`${sheet.name} should have one clear input table`);assert.ok(sheet.tables[0].autofilter,`${sheet.name} must retain its native filter`);assert.deepEqual(sheet.tables[0].bodyNonempty,{},`${sheet.name} must not import example records as user data`);assert.ok(sheet.panes.some(pane=>pane.state==='frozen'&&Number(pane.xSplit)===2&&Number(pane.ySplit)===bodyStart(sheet)-1),'Input headers and identifying columns must stay visible');
  assert.equal(sheet.tables[0].ref,manifest.sheets.find(value=>value.sheet===sheet.name).range,'The documented input range must match its exported table');
  const text=Object.values(sheet.cells).map(cell=>cell.value).filter(value=>typeof value==='string').join(' ');
  assert.match(text,/example/i,`${sheet.name} should show separate examples`);
  if(['Attendance','Recorded shares'].includes(sheet.name))assert.match(text,/optional/i);
  for(const [address,cell]of Object.entries(sheet.cells)){
   assert.ok(!['#REF!','#DIV/0!','#VALUE!','#NAME?','#N/A','#NUM!','#NULL!','#SPILL!','#CALC!'].includes(cell.value),`${sheet.name}!${address} contains an Excel error`);
   if(cell.formula){const [start,end]=sheet.tables[0].ref.split(':').map(coord),at=coord(address);assert.ok(!(at.row>start.row&&at.row<=end.row&&at.col>=start.col&&at.col<=end.col),`${sheet.name}!${address}: input rows must not calculate shares`);}
  }
 }
 const balances=sheets.find(sheet=>sheet.name==='Starting balances');
 assert.match(balances.tables[0].ref,/^B\d+:E\d+$/);dateInput(balances,manifest.sheets.find(value=>value.sheet==='Starting balances').dateInputs[0]);positiveAmount(balances,'E'+bodyStart(balances));
 assert.deepEqual(listValues(validationFor(balances,'B'+bodyStart(balances),'list')),['Amount owed','Unused credit']);
 if(route==='records'){
  const bills=sheets[0],attendance=sheets[1],shares=sheets[2],first=bodyStart(bills),last=bodyEnd(bills);assert.match(bills.tables[0].ref,/^B\d+:K\d+$/);
  assert.deepEqual(listValues(validationFor(bills,'D'+first,'list')),categories);assert.deepEqual(listValues(validationFor(bills,'D'+last,'list')),categories,'Dropdown must cover the whole blank input area');
  assert.deepEqual(listValues(validationFor(bills,'F'+first,'list')),['Yes','No']);assert.deepEqual(listValues(validationFor(bills,'J'+first,'list')),['Yes','No','Unknown']);assert.deepEqual(listValues(validationFor(bills,'K'+first,'list')),['Keep as history','Split after setup']);
  for(const address of ['G'+first,'H'+first,'G'+last,'H'+last])dateInput(bills,address);positiveAmount(bills,'E'+first);
  for(const address of ['C','D'].map(column=>column+bodyStart(attendance)))dateInput(attendance,address);
  for(const address of ['E','F'].map(column=>column+bodyStart(attendance))){const rule=validationFor(attendance,address,'whole');assert.ok(['greaterThanOrEqual','between'].includes(rule.operator));assert.ok(Number(rule.formula1)>=0);}
  positiveAmount(shares,'D'+bodyStart(shares),{zeroAllowed:true});
 }
 return sheets.map(sheet=>({name:sheet.name,table:sheet.tables[0].ref,validationRules:sheet.validations.length}));
}

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'}),summaries=[];
 try{for(const route of ['balances','records']){
  const page=await browser.newPage({viewport:{width:390,height:1050},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true,acceptDownloads:true});page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(pathToFileURL(path.join(__dirname,'historical-onboarding-preview-browser.html')).href);
  const frame=page.frameLocator('iframe'),setup=frame.locator('#owner-household-setup'),anchor=frame.locator('#owner-mobile-simple'),action=(value,id)=>setup.locator(`[data-hs-action="${value}"]${id?`[data-id="${id}"]`:''}`);
  await setup.getByRole('heading',{name:'How would you like to start?',exact:true}).waitFor();await action('hi-route',route).tap();await action('hi-method','sample').tap();
  const historicalBefore=await anchor.evaluate(()=>window.ownerMobileSetup.getState().historical);
  for(const width of [320,390,736]){await page.setViewportSize({width,height:1050});const bounds=await setup.evaluate(root=>{const phone=root.querySelector('.ac-phone').getBoundingClientRect(),main=root.querySelector('[data-hs-main]');return {left:phone.left,right:phone.right,viewport:innerWidth,scroll:main.scrollWidth,client:main.clientWidth};});assert.ok(bounds.left>=-1&&bounds.right<=bounds.viewport+1,JSON.stringify(bounds));assert.ok(bounds.scroll<=bounds.client+1,JSON.stringify(bounds));}
  await page.setViewportSize({width:390,height:1050});const event=page.waitForEvent('download');await action('hi-template').tap();const download=await event;
  const filename=route==='balances'?'starting-balances.xlsx':'past-records.xlsx';assert.equal(download.suggestedFilename(),filename);assert.equal(await download.failure(),null);const bytes=fs.readFileSync(await download.path()),canonical=fs.readFileSync(path.join(__dirname,'template-source',filename));assert.deepEqual(bytes,canonical,'The preview must download the verified canonical workbook bytes');
  summaries.push({route,filename,sheets:checkWorkbook(bytes,route)});assert.deepEqual(await anchor.evaluate(()=>window.ownerMobileSetup.getState().historical),historicalBefore,'A template download must not create or mutate imported financial records');
  await action('hi-sample').tap();await action('hi-import-review').tap();await setup.getByRole('heading',{name:'Ready to bring over',exact:true}).waitFor();const sample=await anchor.evaluate(()=>window.ownerMobileSetup.getState().historical);assert.equal(sample.balances.length,1);assert.equal(sample.bills.length,route==='records'?10:0);assert.deepEqual(errors,[]);await page.close();
 }
 console.log('PASS: Route-specific real XLSX downloads match canonical assets; five-category dropdown, native filtered blank tables, separate examples, optional evidence, date/amount/count validation, frozen headers and preserved sample flows pass at 320/390/736px.');console.log(JSON.stringify(summaries));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
