const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1103-1593-0_26.1103.1593.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');
const python=process.env.PYTHON_EXECUTABLE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1103-1593-0_26.1103.1593.0_x64__3k8sg7r9htsxt/dependencies/python/python.exe';

// Check actual downloaded XLSX bytes independently of the authoring runtime.
// Controlled source-formula checks below verify the exported dropdown contract;
// they are not a substitute for opening it in native Excel. This prototype
// check does not verify native Excel validation/date-picker interactions,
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
  cells[c.attrib['r']]={'value':value,'storageType':t,'format':cell_formats[style] if style<len(cell_formats) else '',**({'formula':f.text} if f is not None else {})}
 links=rels(file);tables=[]
 for part in root.findall('s:tableParts/s:tablePart',n):
  table=E.fromstring(z.read(links[part.attrib['{'+n['r']+'}id']]));bounds=table.attrib['ref'];header=int(re.search(r'\d+',bounds).group());data={a:c['value'] for a,c in cells.items() if within(a,bounds) and coordinate(a)[1]>header and c['value'] not in [None,'']}
  tables.append({'name':table.attrib.get('name'),'ref':bounds,'headers':[c.attrib['name'] for c in table.findall('s:tableColumns/s:tableColumn',n)],'autofilter':table.find('s:autoFilter',n) is not None,'bodyNonempty':data})
 validations=[{**v.attrib,'formula1':v.findtext('s:formula1',default='',namespaces=n),'formula2':v.findtext('s:formula2',default='',namespaces=n)} for v in root.findall('s:dataValidations/s:dataValidation',n)]
 panes=[p.attrib for p in root.findall('s:sheetViews/s:sheetView/s:pane',n)]
 conditional=[{'range':area.attrib.get('sqref',''),'formulas':[f.text for rule in area.findall('s:cfRule',n) for f in rule.findall('s:formula',n)]} for area in root.findall('s:conditionalFormatting',n)]
 result.append({'name':entry.attrib['name'],'cells':cells,'tables':tables,'validations':validations,'panes':panes,'conditionalFormats':conditional})
names={item.attrib['name']:item.text for item in book.findall('s:definedNames/s:definedName',n)}
print(json.dumps({'sheets':result,'definedNames':names,'hasMacros':any('vbaproject' in name.lower() or '/activex/' in name.lower() for name in z.namelist())}))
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
// Evaluate only the scalar Excel functions used by exported date-entry rules.
// This is an independent contract check, not native Excel UI automation.
function formulaEvaluator(formula){
 const input=String(formula).replace(/^=/,''),tokens=[];let index=0;
 const pattern=/\s*("(?:[^"]|"")*"|\d+(?:\.\d+)?|[A-Za-z_$][A-Za-z0-9_$]*|<=|>=|<>|[()+\-*/=<>%,&])/y;
 while(index<input.length){pattern.lastIndex=index;const found=pattern.exec(input);assert.ok(found,'Unsupported exported date rule near '+input.slice(index));tokens.push(found[1]);index=pattern.lastIndex;}
 let at=0;const precedence={'=':1,'<>':1,'<':1,'>':1,'<=':1,'>=':1,'&':2,'+':3,'-':3,'*':4,'/':4};
 function expression(min=0){let value;const token=tokens[at++];if(token==='+'||token==='-')value={unary:token,value:expression(5)};else if(token==='('){value=expression();assert.equal(tokens[at++],')');}else if(token?.startsWith('"'))value={literal:token.slice(1,-1).replaceAll('""','"')};else if(/^\d/.test(token||''))value={literal:Number(token)};else if(tokens[at]==='('){at++;const args=[];if(tokens[at]!==')'){args.push(expression());while(tokens[at]===','){at++;args.push(expression());}}assert.equal(tokens[at++],')');value={call:token.toUpperCase(),args};}else value={ref:token?.replaceAll('$','').toUpperCase()};while(precedence[tokens[at]]>=min){const operator=tokens[at++],rank=precedence[operator];value={operator,left:value,right:expression(rank+1)};}return value;}
 const tree=expression();assert.equal(at,tokens.length,'Entire date rule must be understood');
 const numeric=value=>{if(value===null||value===undefined||value==='')return 0;const result=Number(value);if(!Number.isFinite(result))throw new Error('Not numeric');return result;};
 function evaluate(node,cells){if(Object.hasOwn(node,'literal'))return node.literal;if(node.ref){if(node.ref==='TRUE')return true;if(node.ref==='FALSE')return false;return cells[node.ref]??'';}if(node.unary)return (node.unary==='-'?-1:1)*numeric(evaluate(node.value,cells));if(node.operator){const a=evaluate(node.left,cells),b=evaluate(node.right,cells);switch(node.operator){case '&':return String(a)+String(b);case '+':return numeric(a)+numeric(b);case '-':return numeric(a)-numeric(b);case '*':return numeric(a)*numeric(b);case '/':if(!numeric(b))throw new Error('Divide by zero');return numeric(a)/numeric(b);case '=':return a===b;case '<>':return a!==b;case '<':return numeric(a)<numeric(b);case '>':return numeric(a)>numeric(b);case '<=':return numeric(a)<=numeric(b);case '>=':return numeric(a)>=numeric(b);}}
  if(node.call==='IFERROR'){try{return evaluate(node.args[0],cells);}catch{return evaluate(node.args[1],cells);}}if(node.call==='IF')return evaluate(node.args[0],cells)?evaluate(node.args[1],cells):node.args[2]?evaluate(node.args[2],cells):false;if(node.call==='NOT')return !evaluate(node.args[0],cells);
  const args=node.args.map(value=>evaluate(value,cells));switch(node.call){case 'AND':return args.every(Boolean);case 'OR':return args.some(Boolean);case 'ISBLANK':return args[0]===null||args[0]===undefined||args[0]==='';case 'ISNUMBER':return typeof args[0]==='number'&&Number.isFinite(args[0]);case 'RIGHT':return String(args[0]).slice(-numeric(args[1]));case 'DAY':{const date=new Date(Date.UTC(1899,11,30)+numeric(args[0])*86400000);if(!Number.isFinite(date.getTime()))throw new Error('Invalid date');return date.getUTCDate();}case 'INT':return Math.floor(numeric(args[0]));case 'MOD':{const divisor=numeric(args[1]);if(!divisor)throw new Error('Zero divisor');return ((numeric(args[0])%divisor)+divisor)%divisor;}case 'DATE':{const time=Date.UTC(numeric(args[0]),numeric(args[1])-1,numeric(args[2]));if(!Number.isFinite(time))throw new Error('Invalid date');return (time-Date.UTC(1899,11,30))/86400000;}case 'TEXT':{const number=numeric(args[0]);if(args[1]==='000000')return Math.round(number).toString().padStart(6,'0');if(String(args[1]).toLowerCase()==='ddmmyy'){const date=new Date(Date.UTC(1899,11,30)+number*86400000);if(!Number.isFinite(date.getTime()))throw new Error('Invalid date');return [date.getUTCDate(),date.getUTCMonth()+1,date.getUTCFullYear()%100].map(value=>String(value).padStart(2,'0')).join('');}throw new Error('Unknown date format');}default:throw new Error('Unsupported exported date-rule function '+node.call);}
 }
 return cells=>evaluate(tree,cells);
}
const testedDateRules=new WeakMap();
function dateRuleEvidence(sheet,rule){
 const tested=testedDateRules.get(sheet)||new Set();if(tested.has(rule.formula1))return;tested.add(rule.formula1);testedDateRules.set(sheet,tested);
 const formula=rule.formula1,anchor=(rule.sqref.match(/\$?[A-Z]+\$?\d+/)||[])[0]?.replaceAll('$','');
 assert.ok(anchor,'Date rule needs an input-cell anchor');assert.ok(formula.length<=255,'Date validation must fit Excel\'s formula limit');
 assert.match(formula,/DATE\(/i,'Six digits must be checked as a real calendar date');assert.match(formula,/2000/,'Two-digit years must follow the documented 20YY convention');
 const check=formulaEvaluator(formula);
 for(const [value,valid]of [['',true],[160926,true],['160926',true],[10326,true],['010326',true],['10326',false],['+10326',false],['11e003',false],['160926 ',false],[290224,true],[290200,true],[290223,false],[310426,false],[0,false],['000000',false],['000100',false],[1609260,false],['0160926',false],[160926.5,false],['bad',false],[161326,false]])assert.equal(check({[anchor]:value}),valid,`${sheet.name}: exported date guard for ${JSON.stringify(value)}`);
 const pasted=sheet.conditionalFormats.filter(area=>covers({sqref:area.range},anchor)).flatMap(area=>area.formulas);
 assert.ok(pasted.some(formula=>{try{const check=formulaEvaluator(formula);return check({[anchor]:310426})===true&&check({[anchor]:160926})===false&&check({[anchor]:''})===false;}catch{return false;}}),`${sheet.name}!${anchor}: an invalid pasted date must remain visibly flagged`);
}
function dateInput(sheet,address){const value=sheet.cells[address];assert.ok(value,`${sheet.name}!${address} must be a formatted input`);assert.equal(value.value??null,null,`${sheet.name}!${address} must start blank`);assert.equal(value.format,'000000',`${sheet.name}!${address} must accept DDMMYY codes and preserve leading-zero display, not merely format date serials`);dateRuleEvidence(sheet,validationFor(sheet,address,'custom'));}
function dateRangeInputs(sheet,range){const [first,last]=range.split(':').map(coord),end=last||first;for(let column=first.col;column<=end.col;column++)for(let row=first.row;row<=end.row;row++){let n=column,letters='';while(n){n--;letters=String.fromCharCode(65+n%26)+letters;n=Math.floor(n/26);}dateInput(sheet,letters+row);}}
function dateExample(sheet,address,iso){const value=sheet.cells[address];assert.ok(value,`${sheet.name}!${address} needs its date example`);assert.notEqual(value.storageType,'d',`${sheet.name}!${address} must demonstrate directly entered DDMMYY, not an Excel date serial`);assert.equal(value.format,'000000');const expected=iso.slice(8,10)+iso.slice(5,7)+iso.slice(2,4),actual=String(value.value).padStart(6,'0');assert.equal(actual,expected,`${sheet.name}!${address} must retain the same actual date as a six-digit input code`);}
function dateOrderEvidence(sheet,start,end,present){
 const rules=sheet.conditionalFormats.filter(area=>area.range.split(/\s+/).some(range=>covers({sqref:range},end))).flatMap(area=>area.formulas).filter(formula=>/DATE\(/i.test(formula));
 assert.ok(rules.length,`${sheet.name} needs a parsed-date order check`);
 const findCheck=(fixtures,label)=>{const found=rules.find(formula=>{try{const evaluate=formulaEvaluator(formula);return fixtures.every(([values,expected])=>evaluate(values)===expected);}catch{return false;}});assert.ok(found,`${sheet.name}: ${label} must compare actual dates rather than raw DDMMYY numbers`);return found;};
 findCheck([[{[start]:310126,[end]:10226},false],[{[start]:311226,[end]:10127},false],[{[start]:10226,[end]:310126},true],[{[start]:10127,[end]:311226},true]],'end-before-start highlighting');
 if(present){const countRules=sheet.conditionalFormats.filter(area=>area.range.split(/\s+/).some(range=>covers({sqref:range},present))).flatMap(area=>area.formulas);assert.ok(countRules.some(formula=>{try{const check=formulaEvaluator(formula);return [[310126,10226],[311226,10127]].every(([first,last])=>check({[start]:first,[end]:last,[present]:2})===false&&check({[start]:first,[end]:last,[present]:3})===true);}catch{return false;}}),'Attendance day-count bounds must use parsed inclusive dates across month and year ends');}
}
function positiveAmount(sheet,address,{zeroAllowed=false}={}){const rule=validationFor(sheet,address,'decimal');assert.ok((zeroAllowed?['greaterThanOrEqual','greaterThan','between']:['greaterThan','between']).includes(rule.operator),`${sheet.name}!${address} needs ${zeroAllowed?'nonnegative':'positive'} amount validation`);assert.ok(Number(rule.formula1)>=0);}
function sharedPeople(workbook,manifest){
 const people=workbook.sheets.find(sheet=>sheet.name==='People'),table=people.tables[0],first=coord(table.ref.split(':')[0]).row+1,last=coord(table.ref.split(':').at(-1)).row;
 assert.deepEqual(table.headers,['Person'],'People should provide one authoritative, editable display-name list');
 const peopleText=Object.values(people.cells).map(cell=>cell.value).filter(value=>typeof value==='string').join(' ');
 assert.match(peopleText,/without gaps|no gaps|consecutiv|top to bottom/i,'The compact COUNTA-based source requires clear contiguous-entry guidance');
 const canonical=formula=>String(formula||'').replace(/^=/,'').replaceAll("'People'",'People').replace(/\s/g,'').toUpperCase();
 const source=workbook.definedNames.PersonChoices;
 const expected=`People!$B$${first}:INDEX(People!$B$${first}:$B$${last},MAX(1,COUNTA(People!$B$${first}:$B$${last})))`;
 assert.equal(canonical(source),canonical(expected),'The shared list must follow entered People rows and retain a valid blank-cell range when empty');
 // Evaluate this deliberately bounded, known reference expression independently.
 // This proves its exported semantics, not native Excel's validation UI.
 const resolve=values=>{const count=values.filter(value=>value!==null&&value!==undefined&&value!=='').length,height=Math.max(1,count);return {range:`B${first}:B${first+height-1}`,choices:values.slice(0,height).filter(value=>value!==null&&value!==undefined&&value!=='')};};
 assert.deepEqual(resolve([]),{range:`B${first}:B${first}`,choices:[]},'An empty source must expose no invented people or invalid range');
 assert.deepEqual(resolve(['Alex','Maya']),{range:`B${first}:B${first+1}`,choices:['Alex','Maya']});
 assert.deepEqual(resolve(['Alex','Maya','Jay']),{range:`B${first}:B${first+2}`,choices:['Alex','Maya','Jay']},'Adding Jay once must extend every shared selector');
 const rules=people.validations.filter(rule=>rule.type==='custom'&&covers(rule,'B'+first)),guard=rules.map(rule=>canonical(rule.formula1)).join(' '),highlight=people.conditionalFormats.flatMap(area=>area.formulas).map(canonical).join(' ');
 assert.match(guard,/COUNTIFS\(/,'Person entry must check names against the authoritative list');assert.match(guard,/TRIM\(/,'Person entry must guard leading/trailing whitespace');assert.match(highlight,/COUNTIFS\(/,'Duplicate pasted names must remain visible even when paste bypasses validation');
 const duplicateCount=`COUNTIFS($B$${first}:$B$${last},B${first})`;
 assert.ok(guard.includes(duplicateCount+'=1'),'A new label must occur exactly once');assert.ok(guard.includes(`B${first}=TRIM(B${first})`),'Whitespace guard must require the entered label to equal its trimmed value');
 assert.ok(highlight.includes(duplicateCount+'>1'),'Pasted duplicate labels must be highlighted');assert.ok(highlight.includes(`B${first}<>TRIM(B${first})`),'Pasted edge spaces must be highlighted');
 const unique=values=>values.every(value=>typeof value==='string'&&value===value.trim()&&values.filter(other=>other.toLowerCase()===value.toLowerCase()).length===1);
 assert.equal(unique(['Alex','Maya','Jay']),true);assert.equal(unique(['Jay','jay']),false);assert.equal(unique(['Alex',' Jay ']),false);assert.equal(unique(['Jay Tan','Jay Lim']),true,'Distinct people must not be merged by first name');
 const linked={Bills:['I'],Attendance:['B'],'Recorded shares':['C'],'Starting balances':['C','D']};
 for(const sheet of workbook.sheets){
  if(!linked[sheet.name])continue;
  const start=coord(sheet.tables[0].ref.split(':')[0]).row+1,end=coord(sheet.tables[0].ref.split(':').at(-1)).row;
  for(const column of linked[sheet.name])for(const row of [start,end])assert.equal(canonical(validationFor(sheet,column+row,'list').formula1),'PERSONCHOICES',`${sheet.name}!${column+row} must use the same reusable people source`);
 }
 const meta=manifest.sheets.find(sheet=>sheet.sheet==='People');assert.ok(meta,'People source bounds must be included in the manifest');assert.equal(meta.range,table.ref);
 return {name:'PersonChoices',capacity:last-first+1,emptyChoices:0,twoNames:2,threeNames:3};
}
function sourceDateEvidence(contract,book){
 assert.equal(contract.dateEntry.format,'DDMMYY');assert.equal(contract.dateEntry.numberFormat,'000000');
 assert.equal(contract.dateEntry.yearBase,2000);assert.deepEqual(contract.dateEntry.yearRange,[2000,2099]);assert.equal(contract.dateEntry.calendarPicker,false);
 const proof=book.dateEvidence;assert.ok(proof,'The authoring fixture must exercise actual DDMMYY inputs before restoring blank exports');
 for(const [input,valid,iso,code]of [[null,true,'',''],[160926,true,'2026-09-16','160926'],[10326,true,'2026-03-01','010326'],['010326',true,'2026-03-01','010326'],[290224,true,'2024-02-29','290224'],[290223,false,'','290223'],[310426,false,'','310426'],[0,false,'','000000'],[160926.5,false,'','160927']]){
  const result=proof.evidence.find(row=>row.input===input);assert.ok(result,`Missing authoring fixture input ${JSON.stringify(input)}`);assert.deepEqual([result.valid,result.iso,result.normalizedCode],[valid,iso,code]);
 }
 for(const [start,end]of [[310126,10226],[311226,10127]]){const result=proof.ranges.find(row=>row.start===start&&row.end===end);assert.ok(result);assert.equal(result.inclusiveDays,2);assert.equal(result.reversed,false);}
 assert.equal(proof.validationLength,proof.validationExample.length);assert.ok(proof.validationLength<=255);
 // Source-runtime text coercion is documented separately. Its malformed-text
 // results cannot establish Excel semantics; actual exported rules are evaluated
 // independently by dateRuleEvidence, including leading-zero and signed text.
 const limitations=contract.verification.limitations.join(' ');assert.match(limitations,/Native Excel.*not exercised/i);assert.match(limitations,/RIGHT\/TEXT.*leading zero/i);
 for(const input of ['10326','+10326','11e003']){const result=proof.textShapeEvidence.find(row=>row.input===input);assert.ok(result);assert.equal(result.expectedValid,false);}
 return {authoringCases:proof.evidence.length,textShapeCases:proof.textShapeEvidence.length,validationLength:proof.validationLength,nativeExcelInteraction:false};
}
function checkWorkbook(buffer,route){
 const workbook=inspect(buffer),{sheets}=workbook,expected=route==='balances'?['People','Starting balances']:['People','Bills','Attendance','Recorded shares','Starting balances'];
 const contract=JSON.parse(fs.readFileSync(path.join(__dirname,'template-source','template-manifest.json'),'utf8')),manifest=contract.workbooks.find(book=>book.filename===(route==='balances'?'starting-balances.xlsx':'past-records.xlsx'));
 const dateEvidence=sourceDateEvidence(contract,manifest);
 const bodyStart=sheet=>coord(sheet.tables[0].ref.split(':')[0]).row+1,bodyEnd=sheet=>coord(sheet.tables[0].ref.split(':').at(-1)).row;
 assert.deepEqual(sheets.map(sheet=>sheet.name),expected);assert.equal(workbook.hasMacros,false,'Date entry and shared people choices must not require macros or ActiveX');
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
 const personEvidence=sharedPeople(workbook,manifest);
 const balances=sheets.find(sheet=>sheet.name==='Starting balances');
 assert.match(balances.tables[0].ref,/^B\d+:E\d+$/);dateInput(balances,manifest.sheets.find(value=>value.sheet==='Starting balances').dateInputs[0]);positiveAmount(balances,'E'+bodyStart(balances));
 assert.deepEqual(listValues(validationFor(balances,'B'+bodyStart(balances),'list')),['Amount owed','Unused credit']);
 if(route==='records'){
  const bills=sheets.find(sheet=>sheet.name==='Bills'),attendance=sheets.find(sheet=>sheet.name==='Attendance'),shares=sheets.find(sheet=>sheet.name==='Recorded shares'),first=bodyStart(bills),last=bodyEnd(bills);assert.match(bills.tables[0].ref,/^B\d+:K\d+$/);
  assert.equal(bills.tables[0].headers[2],'Bill type');assert.ok(!bills.tables[0].headers.includes('Category'),'Bill type replaces Category rather than duplicating it');
  assert.deepEqual(listValues(validationFor(bills,'D'+first,'list')),categories);assert.deepEqual(listValues(validationFor(bills,'D'+last,'list')),categories,'Dropdown must cover the whole blank input area');
  assert.deepEqual(listValues(validationFor(bills,'F'+first,'list')),['Yes','No']);assert.deepEqual(listValues(validationFor(bills,'J'+first,'list')),['Yes','No','Unknown']);assert.deepEqual(listValues(validationFor(bills,'K'+first,'list')),['Keep as history','Split after setup']);
  for(const address of ['G'+first,'H'+first,'G'+last,'H'+last])dateInput(bills,address);positiveAmount(bills,'E'+first);
  for(const address of ['C','D'].map(column=>column+bodyStart(attendance)))dateInput(attendance,address);
  for(const address of ['E','F'].map(column=>column+bodyStart(attendance))){const rule=validationFor(attendance,address,'whole');assert.ok(['greaterThanOrEqual','between'].includes(rule.operator));assert.ok(Number(rule.formula1)>=0);}
  positiveAmount(shares,'D'+bodyStart(shares),{zeroAllowed:true});
  for(const [address,iso]of [['G8','2026-09-16'],['H8','2026-10-15'],['G9','2026-09-20'],['H9','2026-10-19']])dateExample(bills,address,iso);
  for(const [address,iso]of [['C8','2026-09-16'],['D8','2026-10-15']])dateExample(attendance,address,iso);
  dateOrderEvidence(bills,'G'+first,'H'+first);dateOrderEvidence(attendance,'C'+bodyStart(attendance),'D'+bodyStart(attendance),'E'+bodyStart(attendance));
 }
 for(const sheet of sheets.filter(sheet=>['Bills','Attendance','Starting balances'].includes(sheet.name))){const guidance=Object.values(sheet.cells).map(cell=>cell.value).filter(value=>typeof value==='string').join(' ');assert.match(guidance,/DDMMYY/,`${sheet.name} must state the six-digit entry format beside the inputs`);assert.match(guidance,/160926/,`${sheet.name} must supply a direct six-digit entry example`);assert.match(guidance,/20YY|2000\s*[–-]\s*2099/,`${sheet.name} must state how the two-digit year is interpreted`);assert.doesNotMatch(guidance,/DD\/MM\/YYYY|DD\s+MMM\s+YYYY|double-click.*Excel for the web/i,`${sheet.name} must not instruct users to type separators or promise a picker for numeric codes`);for(const range of manifest.sheets.find(value=>value.sheet===sheet.name).dateInputs||[])dateRangeInputs(sheet,range);}
 return {sheets:sheets.map(sheet=>({name:sheet.name,table:sheet.tables[0].ref,validationRules:sheet.validations.length})),personEvidence,dateEvidence};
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
 console.log('PASS: Actual route downloads contain direct DDMMYY input codes, leading-zero display, independently evaluated calendar-valid exported rules, parsed month/year boundary checks, Bill type choices, shared People lists, blank tables, separate examples and preserved mobile flows. Authoring-runtime RIGHT/TEXT text coercion is documented separately; native Excel typing/paste/list interaction remains a separate E2E check.');console.log(JSON.stringify(summaries));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
