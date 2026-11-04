import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {FileBlob, Workbook, SpreadsheetFile} from '@oai/artifact-tool';

const here=path.dirname(fileURLToPath(import.meta.url));
const workspace=path.resolve(here,'../../../..');
const out=path.join(workspace,'outputs/mobile-onboarding-templates');
await fs.mkdir(out,{recursive:true});
const categoryNames=['Electricity','Water','Gas','Refuse','Internet'];
const c={ink:'#203A31',muted:'#64746C',green:'#205C48',amber:'#FFF2CE',soft:'#EDF4EF',line:'#D8E2DB',white:'#FFFFFF'};
const personChoicesFormula='=People!$B$13:INDEX(People!$B$13:$B$112,MAX(1,COUNTA(People!$B$13:$B$112)))';
const manifest={categories:categoryNames,dateEntry:{format:'DDMMYY',numberFormat:'000000',storage:'numeric or six-digit numeric text input code, not an Excel date serial',yearBase:2000,yearRange:[2000,2099],normalization:'Require an integer numeric code or exactly six numeric text digits; pad numeric codes to six digits, split DD, MM, YY, map YY to 2000+YY and validate the calendar date before import.',calendarPicker:false},peopleSource:{sheet:'People',range:'B13:B112',capacity:100,definedName:'PersonChoices',formula:personChoicesFormula},verification:{sourceExpressions:'Artifact calculation tested empty, two names, adding a third, duplicates, whitespace and distinct labels; inputs restored before export.',dateExpressions:'Artifact calculation tested valid/invalid calendar codes, blanks, zero, decimals, numeric and six-digit text entries, and parsed month/year date ranges. Independent native-formula verification covers malformed text shape; all fixture inputs are restored before export.',definedName:'Retained on exported-workbook reopen; independent ZIP/XML verification covers its exact range formula.',limitations:['Native Excel dropdown/entry/paste interaction not exercised.','Six-digit date-code inputs intentionally do not provide the native Excel date-cell calendar.','Artifact RIGHT/TEXT formula evaluation drops leading zeroes in numeric-looking text, so malformed text-shape outcomes are recorded separately for independent native-formula verification. The rendered numeric 10326 fixture correctly displays 010326 with 000000 formatting.','Artifact COUNTA of an empty dynamic named reference coerces its blank to zero; fixture tests the direct source count and INDEX endpoint instead.','Enter names contiguously within the 100 reserved People rows.']},workbooks:[]};
function cell(sheet,address,value){sheet.getRange(address).values=[[value]];}
function init(book,name,title,lastCol,widths){
 const s=book.worksheets.add(name);s.showGridLines=false;
 const area=s.getRange(`A1:${lastCol}120`);area.format.font={name:'Arial',size:11,color:c.ink};area.format.rowHeight=23;area.format.verticalAlignment='center';
 s.getRange('A1:A120').format.columnWidth=3;
 for(const [col,width]of Object.entries(widths))s.getRange(`${col}1:${col}120`).format.columnWidth=width;
 cell(s,'B2',title);s.getRange(`B2:${lastCol}2`).format.font={name:'Arial',size:16,bold:true,color:c.ink};
 s.getRange(`B3:${lastCol}3`).format.borders={bottom:{style:'thin',color:c.line}};s.getRange(`B3:${lastCol}3`).format.rowHeight=7;
 s.tabColor=c.green;
 return s;
}
function text(sheet,row,message,lastCol='F',kind='instruction'){
 cell(sheet,`B${row}`,message);const range=sheet.getRange(`B${row}:${lastCol}${row}`);range.format.font={name:'Arial',size:10,color:kind==='example'?c.ink:c.muted};range.format.rowHeight=22;
 if(kind==='example')range.format.fill=c.soft;
}
function table(s,range,name,headers){
 const start=Number(range.match(/\d+/)[0]),last=range.split(':')[1].replace(/\d+/,''),first=range.match(/^[A-Z]+/)[0];
 s.getRange(`${first}${start}:${last}${start}`).values=[headers];
 const t=s.tables.add(range,true,name);t.showFilterButton=true;t.showBandedColumns=false;t.showTotals=false;
 const header=s.getRange(`${first}${start}:${last}${start}`);header.format.fill=c.green;header.format.font={name:'Arial',size:10,bold:true,color:c.white};header.format.wrapText=true;header.format.rowHeight=37;header.format.horizontalAlignment='center';
 const end=Number(range.split(':')[1].match(/\d+/)[0]);const input=s.getRange(`${first}${start+1}:${last}${end}`);input.format.fill=c.amber;input.format.font={name:'Arial',size:11,color:c.ink};
 s.freezePanes.freezeRows(start);s.freezePanes.freezeColumns(2);
 return {sheet:s.name,table:name,range,input:`${first}${start+1}:${last}${end}`,headerRow:start};
}
function list(s,range,values){s.getRange(range).dataValidation={rule:{type:'list',values}};}
function personList(s,range){s.getRange(range).dataValidation={rule:{type:'list',formula1:'PersonChoices'}};}
function validation(s,range,type,operator,formula1,formula2){s.dataValidations.add({range,rule:{type,operator,formula1,...(formula2===undefined?{}:{formula2})}});}
function money(s,range){s.getRange(range).setNumberFormat('"$"#,##0.00');s.getRange(range).format.horizontalAlignment='right';validation(s,range,'decimal','greaterThan',0);}
const dateSerial=ref=>`DATE(2000+MOD(${ref},100),MOD(INT(${ref}/100),100),INT(${ref}/10000))`;
const dateCodeValid=ref=>`OR(ISBLANK(${ref}),IFERROR(AND(OR(ISNUMBER(${ref}),${ref}=RIGHT("000000"&INT(${ref}*1),6)),MOD(${ref},1)=0,${ref}*1>0,${ref}*1<1000000,MOD(INT(${ref}/100),100)>0,MOD(INT(${ref}/100),100)<13,DAY(${dateSerial(ref)})=INT(${ref}/10000)),FALSE))`;
const invalidRange=(start,end)=>`IFERROR(AND(${start}<>"",${end}<>"",${dateCodeValid(start)},${dateCodeValid(end)},${dateSerial(end)}<${dateSerial(start)}),FALSE)`;
function dates(s,range){const first=range.split(':')[0],guard=dateCodeValid(first);if(guard.length>255)throw new Error('Date validation exceeds Excel input limit.');s.getRange(range).setNumberFormat('000000');s.getRange(range).format.horizontalAlignment='center';s.getRange(range).dataValidation={rule:{type:'custom',formula1:guard}};s.getRange(range).conditionalFormats.addCustom(`AND(NOT(ISBLANK(${first})),NOT(${guard}))`,{fill:'#FCE4E1',font:{color:'#A62622'}});}
function addPeople(book){
 const s=init(book,'People','People','E',{B:29,C:22,D:24,E:22});
 text(s,4,'Add each person once, from the top down. Their name becomes selectable on every other sheet.','E');
 text(s,5,'Use a distinct name for each person. For two people named Jay, use Jay Tan and Jay Lim.','E');
 text(s,6,'No gaps or spaces at the start/end. This template has room for 100 people.','E');
 text(s,7,'EXAMPLES ONLY — replace with your own people in the amber table below.','E','example');
 s.getRange('B8:B10').values=[['Alex'],['Maya'],['Jay']];s.getRange('B8:E10').format.fill=c.soft;
 text(s,11,'Duplicate names or extra spaces are highlighted. Correct them before importing.','E');
 const meta=table(s,'B12:B112','PeopleTable',['Person']);
 const uniqueRule='OR(B13="",AND(B13=TRIM(B13),COUNTIFS($B$13:$B$112,B13)=1))';
 s.getRange('B13:B112').dataValidation={rule:{type:'custom',formula1:uniqueRule}};
 s.getRange('B13:B112').conditionalFormats.addCustom('AND(B13<>"",OR(B13<>TRIM(B13),COUNTIFS($B$13:$B$112,B13)>1))',{fill:'#FCE4E1',font:{color:'#A62622'}});
 book.names.add('PersonChoices',personChoicesFormula);
 return {...meta,optional:false,dropdowns:[],sourceRange:'B13:B112',capacity:100,definedName:'PersonChoices',definedNameFormula:personChoicesFormula,duplicateRule:uniqueRule,exampleRows:[8,9,10],render:'B2:E19'};
}
function addBalances(book,optional=false){
 const s=init(book,'Starting balances',optional?'Starting balances (optional)':'Starting balances','E',{B:23,C:24,D:27,E:18});
 text(s,4,'Fill amber cells with agreed amounts. Exclude bills you will split after setup.','E');
 text(s,5,'Person is the debtor or credit owner; the next column names the recipient or holder.','E');
 cell(s,'B6','Start tracking from');s.getRange('B6').format.font={name:'Arial',size:11,bold:true,color:c.ink};s.getRange('C6').format.fill=c.amber;dates(s,'C6');
 text(s,7,'Type or paste DDMMYY, e.g. 160926. No slashes; YY means 20YY (2000–2099).','E');
 text(s,8,'EXAMPLES ONLY — do not enter these rows in your table.','E','example');
 text(s,9,'Amount owed: Maya owes Alex $80.00.','E','example');
 text(s,10,'Unused credit: Maya has $25.00 held by Alex.','E','example');
 text(s,11,'Select names from People. Use one row per pair; leave blank if everyone is settled.','E');
 const meta=table(s,'B12:E62','StartingBalancesTable',['Type','Person','Owed to / held by','Amount (SGD)']);
 list(s,'B13:B62',['Amount owed','Unused credit']);money(s,'E13:E62');
 personList(s,'C13:D62');
 return {...meta,optional,dropdowns:[{range:'B13:B62',values:['Amount owed','Unused credit']}],personDropdowns:[{range:'C13:D62',definedName:'PersonChoices'}],dateInputs:['C6'],dateGuidance:['B7'],positiveAmounts:['E13:E62'],render:'B2:E19'};
}
function addBills(book){
 const s=init(book,'Bills','Past household bills','K',{B:20,C:24,D:19,E:19,F:15,G:18,H:18,I:22,J:18,K:24});
 text(s,4,'Fill the amber table. One row is one bill; add every period underneath.','K');
 text(s,5,'Billing period is a grouping label such as Oct 2026. Bill start and end are the actual service dates.','K');
 text(s,6,'Type or paste DDMMYY, e.g. 160926. No slashes; YY means 20YY (2000–2099).','K');
 text(s,7,'EXAMPLES ONLY — these rows are guidance, not records to import.','K','example');
 s.getRange('B8:K8').values=[['Oct 2026','Oct water','Water',80,'Yes',160926,151026,'Alex','Yes','Split after setup']];
 s.getRange('B9:K9').values=[['Oct 2026','Oct internet','Internet',60,'Yes',200926,191026,'Alex','Yes','Keep as history']];
 s.getRange('B8:K9').format.fill=c.soft;s.getRange('E8:E9').setNumberFormat('"$"#,##0.00');s.getRange('G8:H9').setNumberFormat('000000');s.getRange('G8:H9').format.horizontalAlignment='center';
 text(s,10,'Select Paid by from People. Bill label must be unique; reuse it on Recorded shares.','K');
 text(s,11,'Keep as history preserves past costs. Split after setup waits in Bills for normal review and publication.','K');
 const meta=table(s,'B12:K112','PastBillsTable',['Billing period','Bill label','Bill type','Entered amount (SGD)','GST included?','Bill start','Bill end','Paid by','Provider paid?','Handling']);
 const dropdowns=[{range:'D13:D112',values:categoryNames},{range:'F13:F112',values:['Yes','No']},{range:'J13:J112',values:['Yes','No','Unknown']},{range:'K13:K112',values:['Keep as history','Split after setup']}];
 for(const d of dropdowns)list(s,d.range,d.values);money(s,'E13:E112');dates(s,'G13:H112');
 personList(s,'I13:I112');
 s.getRange('F8:F112').format.horizontalAlignment='center';s.getRange('J8:J112').format.horizontalAlignment='center';
 s.getRange('H13:H112').conditionalFormats.addCustom(invalidRange('G13','H13'),{fill:'#FCE4E1',font:{color:'#A62622'}});
 return {...meta,optional:false,dropdowns,personDropdowns:[{range:'I13:I112',definedName:'PersonChoices'}],dateInputs:['G13:H112'],dateGuidance:['B6'],positiveAmounts:['E13:E112'],exampleRows:[8,9],render:'B2:K19'};
}
function addAttendance(book){
 const s=init(book,'Attendance','Recorded attendance (optional)','F',{B:25,C:21,D:21,E:18,F:18});
 text(s,4,'Use known counts only. Each row covers one resident and one exact range, without creating calendar dates.','F');
 text(s,5,'Enter whole days. Use 0 for a known zero; leave unknown values blank.','F');
 text(s,6,'Type or paste DDMMYY, e.g. 160926. No slashes; YY means 20YY (2000–2099).','F');
 text(s,7,'EXAMPLE ONLY — Maya was Present for 20 days and had 2 guest-days.','F','example');
 s.getRange('B8:F8').values=[['Maya',160926,151026,20,2]];s.getRange('B8:F8').format.fill=c.soft;s.getRange('C8:D8').setNumberFormat('000000');s.getRange('C8:D8').format.horizontalAlignment='center';
 text(s,9,'160926–151026 covers 30 days. Two guests on one date count as two guest-days.','F');
 text(s,10,'Select names from People. Counts must fit the resident’s stay and the exact bill dates.','F');
 text(s,11,'This whole sheet may stay blank when keeping agreed history without reconstructing attendance.','F');
 const meta=table(s,'B12:F112','AttendanceCountsTable',['Resident','Coverage start','Coverage end','Present days','Guest-days']);
 dates(s,'C13:D112');validation(s,'E13:F112','whole','between',0,99999);s.getRange('E13:F112').setNumberFormat('0');
 personList(s,'B13:B112');
 s.getRange('D13:D112').conditionalFormats.addCustom(invalidRange('C13','D13'),{fill:'#FCE4E1',font:{color:'#A62622'}});
 s.getRange('E13:E112').conditionalFormats.addCustom(`IFERROR(AND(C13<>"",D13<>"",E13<>"",${dateCodeValid('C13')},${dateCodeValid('D13')},${dateSerial('D13')}>=${dateSerial('C13')},E13>${dateSerial('D13')}-${dateSerial('C13')}+1),FALSE)`,{fill:'#FCE4E1',font:{color:'#A62622'}});
 return {...meta,optional:true,dropdowns:[],personDropdowns:[{range:'B13:B112',definedName:'PersonChoices'}],dateInputs:['C13:D112'],dateGuidance:['B6'],wholeCounts:['E13:F112'],exampleRows:[8],render:'B2:F19'};
}
function addShares(book){
 const s=init(book,'Recorded shares','Previously agreed shares (optional)','D',{B:26,C:25,D:24});
 text(s,4,'Previously agreed personal bill shares only. Unpaid amounts belong in Starting balances.','D');
 text(s,5,'Select a person from People. Match Bill label exactly to the Bills sheet.','D');
 text(s,6,'Leave this sheet blank for unsplit bills, or when old personal shares are unknown.','D');
 text(s,7,'EXAMPLES ONLY — agreed portions of the same internet bill.','D','example');
 s.getRange('B8:D10').values=[['Oct internet','Alex',20],['Oct internet','Maya',20],['Oct internet','Jay',20]];s.getRange('B8:D10').format.fill=c.soft;s.getRange('D8:D10').setNumberFormat('"$"#,##0.00');
 text(s,11,'Use 0 for a known zero. Never repeat a room total as each roommate’s personal share.','D');
 const meta=table(s,'B12:D112','RecordedSharesTable',['Bill label','Resident','Agreed share (SGD)']);
 s.getRange('D13:D112').setNumberFormat('"$"#,##0.00');validation(s,'D13:D112','decimal','greaterThanOrEqual',0);
 personList(s,'C13:C112');
 return {...meta,optional:true,dropdowns:[],personDropdowns:[{range:'C13:C112',definedName:'PersonChoices'}],nonnegativeAmounts:['D13:D112'],exampleRows:[8,9,10],render:'B2:D19'};
}
function exerciseDates(book){
 const s=book.worksheets.getItem('People'),input=s.getRange('F115'),probe=s.getRange('G115:G116'),evidence=[];
 input.setNumberFormat('000000');
 probe.formulas=[['='+dateCodeValid('F115')],['=IF(AND(F115<>"",G115),TEXT('+dateSerial('F115')+',"yyyy-mm-dd"),"")']];
 const cases=[['blank',null,true,'',''],['typed digits',160926,true,'2026-09-16','160926'],['numeric paste lost zero',10326,true,'2026-03-01','010326'],['six-digit text paste','010326',true,'2026-03-01','010326'],['numeric text paste','160926',true,'2026-09-16','160926'],['leap day',290224,true,'2024-02-29','290224'],['leap year 2000',290200,true,'2000-02-29','290200'],['non-leap day',290223,false,'','290223'],['invalid April day',310426,false,'','310426'],['zero',0,false,'','000000'],['seven digits',1160926,false,'','1160926'],['fraction',160926.5,false,'','160927'],['letters','abcdef',false,'','']];
 for(const [label,value,valid,iso,padded]of cases){if(value===null)input.clear({applyTo:'contents'});else input.values=[[value]];book.recalculate();const actual=probe.values.map(row=>row[0]);const normalizedCode=value===null||!Number.isFinite(Number(value))?'':String(Math.round(Number(value))).padStart(6,'0');if(actual[0]!==valid||actual[1]!==iso||valid&&normalizedCode!==padded)throw new Error('DDMMYY fixture '+label+' failed: '+JSON.stringify(actual));evidence.push({label,input:value,valid:actual[0],iso:actual[1],normalizedCode});}
 // Artifact's RIGHT/TEXT calculation drops leading zeroes in numeric-looking
 // text. Preserve the exact native Excel formula and record its evaluation
 // limit; independent export verification checks these text-shape cases.
 const textShapeEvidence=[];
 for(const value of ['10326','+10326','11e003','1.6E5']){input.values=[[value]];book.recalculate();textShapeEvidence.push({input:value,expectedValid:false,artifactValid:probe.values[0][0],artifactIso:probe.values[1][0]});}
 input.clear({applyTo:'contents'});probe.clear({applyTo:'contents'});
 const range=s.getRange('F115:G115'),rangeProbe=s.getRange('H115:I115'),ranges=[];
 rangeProbe.formulas=[['='+dateSerial('G115')+'-'+dateSerial('F115')+'+1'],['='+invalidRange('F115','G115')]];
 for(const [start,end,days,reversed]of [[311226,10127,2,false],[310126,10226,2,false],[160926,151026,30,false],[151026,160926,-28,true]]){range.values=[[start,end]];book.recalculate();const actual=rangeProbe.values[0];if(actual[0]!==days||actual[1]!==reversed)throw new Error('DDMMYY range fixture failed: '+JSON.stringify(actual));ranges.push({start,end,inclusiveDays:actual[0],reversed:actual[1]});}
 range.clear({applyTo:'contents'});rangeProbe.clear({applyTo:'contents'});
 return {cases,ranges,evidence,textShapeEvidence,validationExample:dateCodeValid('G13'),validationLength:dateCodeValid('G13').length};
}
async function finish(book,filename,sheets){
 const people=book.worksheets.getItem('People'),fixture=people.getRange('D115:D117'),evidence=[];
 // The renderer coerces an empty dynamic named reference to zero. Exercise the
 // exact source-count/end expressions here; the exported name is checked again
 // independently in ZIP/XML, while native Excel interaction stays unverified.
 fixture.formulas=[['=COUNTA(People!$B$13:$B$112)'],['=IF(COUNTA(People!$B$13:$B$112)>0,INDEX(People!$B$13:$B$112,COUNTA(People!$B$13:$B$112)),"")'],['=OR(B13="",AND(B13=TRIM(B13),COUNTIFS($B$13:$B$112,B13)=1))']];
 for(const [label,values,count,last,valid] of [['empty',[],0,'',true],['two people',['Alex','Maya'],2,'Maya',true],['add Jay',['Alex','Maya','Jay'],3,'Jay',true],['duplicate',['Jay','Jay'],2,'Jay',false],['extra space',[' Jay'],1,' Jay',false],['distinct labels',['Jay Tan','Jay Lim'],2,'Jay Lim',true]]){
  people.getRange('B13:B112').clear({applyTo:'contents'});
  if(values.length)people.getRange('B13').write(values.map(value=>[value]));
  book.recalculate();const actual=fixture.values.map(row=>row[0]);
  if(actual[0]!==count||actual[1]!==last||actual[2]!==valid)throw new Error('People fixture '+label+' failed: '+JSON.stringify(actual));
  evidence.push({label,source:values,choices:actual[0],lastChoice:actual[1],firstEntryValid:actual[2]});
 }
 people.getRange('B13:B112').clear({applyTo:'contents'});fixture.clear({applyTo:'contents'});
 const dateEvidence=exerciseDates(book);
 const zeroExample=book.worksheets.getItem('Starting balances').getRange('C6');zeroExample.values=[[10326]];book.recalculate();
 const zeroPreview=await book.render({sheetName:'Starting balances',range:'B2:E7',scale:1.5,format:'png'});await fs.writeFile(path.join(here,filename.replace('.xlsx','')+'-leading-zero.png'),new Uint8Array(await zeroPreview.arrayBuffer()));zeroExample.clear({applyTo:'contents'});
 book.recalculate();
 for(const meta of sheets){
  const result=await book.inspect({kind:'table',range:`'${meta.sheet}'!B${meta.headerRow}:${meta.range.split(':')[1].replace(/\d+/,'')}${meta.headerRow+3}`,include:'values,formulas',tableMaxRows:4,tableMaxCols:10,maxChars:1800});
  console.log(filename,meta.sheet,result.ndjson);
  const preview=await book.render({sheetName:meta.sheet,range:meta.render,scale:1.5,format:'png'});
  await fs.writeFile(path.join(here,filename.replace('.xlsx','')+'-'+meta.sheet.toLowerCase().replaceAll(' ','-')+'.png'),new Uint8Array(await preview.arrayBuffer()));
 }
 const errors=await book.inspect({kind:'match',searchTerm:'#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!',options:{useRegex:true,maxResults:20},maxChars:1000});console.log('Error scan:',errors.ndjson);
 const exported=await SpreadsheetFile.exportXlsx(book);await exported.save(path.join(out,filename));
 const reopened=await SpreadsheetFile.importXlsx(await FileBlob.load(path.join(out,filename)));
 const names=await reopened.inspect({kind:'definedName',maxChars:1800});
 console.log(filename,'reopened names',names.ndjson);
 manifest.workbooks.push({filename,path:path.join(out,filename),sheets,peopleEvidence:evidence,dateEvidence});
}
const balances=Workbook.create();await finish(balances,'starting-balances.xlsx',[addPeople(balances),addBalances(balances)]);
const history=Workbook.create();const historySheets=[addPeople(history),addBills(history),addAttendance(history),addShares(history),addBalances(history,true)];await finish(history,'past-records.xlsx',historySheets);
await fs.writeFile(path.join(here,'template-manifest.json'),JSON.stringify(manifest,null,2));
console.log('Exported both onboarding workbooks.');
