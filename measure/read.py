"""Reads what a recording run wrote: which controls a spec pressed, and which of the list are left.

  gh run download <run id> -p 'pressed-*' -D <a new folder>
  python3 -I measure/read.py <that folder> [area]

Run it from the repository's root, on the commit the run was made from."""
import json,re,sys,glob,collections,subprocess,tempfile,os
folder=sys.argv[1]; only=(sys.argv[2] if len(sys.argv)>2 else '').lower()
listed=os.path.join(tempfile.mkdtemp(),'controls.json')
subprocess.run(['node','measure/list.mjs',listed],check=True,stdout=subprocess.DEVNULL)
marks={m['id']:m for m in json.load(open(listed))}
def file(i): return i.split(':')[0]
byfile=collections.defaultdict(list)
for m in marks.values(): byfile[file(m['id'])].append(m)
# usages of each component, by name
use=collections.defaultdict(list)
for m in marks.values():
    if not m['intrinsic']: use[m['tag']].append(m)
def bare(m):
    # its action comes from outside: a prop handed on, or a spread
    vals=[m['attrs'][h].strip('{}').strip() for h in m['handlers']]
    act=[v for v in vals if re.fullmatch(r'(props\.)?on[A-Z]\w*|onChange|(\w+\.)?onClick',v) or re.search(r'\bon[A-Z]\w*\(',v)]
    return bool(act) or (m['spread'] and not m['handlers'])
generic={}
own=collections.Counter((file(m['id']),m['component']) for m in marks.values() if m['intrinsic'])
for m in marks.values():
    c=m['component']
    if not c or not bare(m) or own[(file(m['id']),c)]>2: continue
    us=[u for u in use.get(c,[]) if u['component']!=c]
    if len(us)>=2: generic[(file(m['id']),c)]=[u['id'] for u in us]
def is_generic(m): return (file(m['id']),m['component']) in generic
def resolve(chain):
    """the control a press lands on: up through shared components to where it is used"""
    chain=[c for c in chain if c in marks]
    if not chain: return None
    at=0
    while True:
        m=marks[chain[at]]
        if not is_generic(m): return m['id']
        nxt=next((k for k in range(at+1,len(chain)) if marks[chain[k]]['tag']==m['component']),None)
        if nxt is None: return m['id']
        at=nxt
def credited(chain,con):
    first=resolve(chain)
    chain=[c for c in chain if c in marks]
    return ({first} if first else set())|{c for c in chain[1:5] if c in con and not marks[c]['intrinsic']}
def controls():
    out={}
    for m in marks.values():
        if m['intrinsic'] and not is_generic(m): out[m['id']]=m
    todo=[u for us in generic.values() for u in us]
    seen=set()
    while todo:
        u=todo.pop()
        if u in seen: continue
        seen.add(u)
        m=marks[u]
        if is_generic(m): continue
        out[u]=m
    act={'onClick','onDoubleClick','onContextMenu','onChange','onMouseDown','onPointerDown','onDrop','onInput','onAuxClick'}
    native={'button','input','select','textarea','a','summary'}
    def is_control(m):
        if not m['intrinsic']: return True
        if m['tag'] in native: return 'hidden' not in m['attrs'].get('type','')
        return re.fullmatch(r'button|menuitem\w*|tab|switch|option|checkbox|radio|treeitem|slider|separator|link|combobox',m['role'] or '') is not None or (bool({'onClick','onDoubleClick'}&set(m['handlers'])) and 'stopPropagation' not in m['attrs'].get('onClick','')+m['attrs'].get('onDoubleClick',''))
    return {i:m for i,m in out.items() if is_control(m)}
con=controls()
press=collections.defaultdict(lambda:{'how':set(),'specs':set(),'names':set()})
scripted=set(); seen=collections.defaultdict(set)
cmd=collections.defaultdict(lambda:{'via':set(),'specs':set(),'menus':set()})
items=collections.defaultdict(set)
registry=None; native=collections.defaultdict(bool); specs=set()
for path in glob.glob(folder+'/**/*.jsonl',recursive=True):
    for line in open(path):
        try: r=json.loads(line)
        except Exception: continue
        w=r['what']
        if w=='native':
            native[(re.sub(r'.*?/','',r['where'],1) if '/' in r['where'] else r['where'],r['id'])]|=r['pressed']; continue
        specs.add(r['spec'])
        if w=='registry':
            if registry is None or len(r['registry']['commands'])>len(registry['commands']): registry=r['registry']
        elif w=='command':
            c=cmd[r['id']]; c['via'].add(r['via']); c['specs'].add(r['spec'])
            if r['testid']: c['menus'].add((r['kind'],r['testid']))
        elif w=='seen':
            for i in credited(r['chain'],con): seen[i].add(r['spec'])
        elif w=='press':
            for i in credited(r['chain'],con):
                m=marks[i]; base=marks[r['chain'][0]]
                if not r['trusted'] and not (base['tag']=='select' and r['how'] in('change','input')): scripted.add(i); continue
                how=r['how'].split()[0]
                if how=='key':
                    k=r['how'][4:]
                    if k.split('+')[-1] in('Control','Shift','Alt','Meta','Tab'): continue
                    if (base['tag'] in('button','a','summary') or base['role'] in('menuitem','tab','switch','option','menuitemradio','menuitemcheckbox')) and k not in('Enter',' '): continue
                p=press[i]; p['how'].add(how); p['specs'].add(r['spec']); p['names'].add(r['name'])
d={'controls':{i:{**{k:m[k] for k in('id','tag','component','testid','keys','handlers','role')},'pressed':sorted(press[i]['how']) if i in press else [],'scripted':i in scripted,'seen':len(seen.get(i,())),'names':sorted(press[i]['names'])[:3] if i in press else []} for i,m in con.items()},
 'commands':{c['id']:{**c,'via':sorted(cmd[c['id']]['via']) if c['id'] in cmd else []} for c in (registry or {'commands':[]})['commands']},
 'menus':(registry or {}).get('menus',{}),
 'native':[{'where':k[0],'id':k[1],'pressed':v} for k,v in sorted(native.items(),key=str)]}
n=len(con); p=sum(1 for i in con if i in press)
print('specs heard',len(specs)); print('controls',n,'pressed',p,'seen but not pressed',sum(1 for i in con if i not in press and i in seen),'never seen',sum(1 for i in con if i not in press and i not in seen))
cs=(registry or {'commands':[]})['commands']; person=lambda c: any(v!='app' for v in cmd[c]['via']) if c in cmd else False
print('commands',len(cs),'run by a person',sum(person(c['id']) for c in cs),'run at all',sum(c['id'] in cmd for c in cs))
print('native',len(native),'pressed',sum(native.values()))
B=r'''^src/(components/(FeedbackDialog|PictureViewer|OldConversationSheet|SourceKeyField|FindSourcesPanel|UsageDataCard|canvases/|figures/|providers/|ai/(AccountsSection|AddSheet|DocumentSearchRows|AiSettings|LimitsSection)|noteAsk/NoteAskPillX|InfoPanel.tsx:343)|editor/(AnalysisCall|AnalysisTableView|AnswerView|AskedQuotes|Chart|CalculatedFigure|CodeBlock|Comparison|EditField|FoundPassages|MindCall|OpenAsTable|PropertySource|ScopePicker|SelectionMenu.tsx:1044|SelectionMenu.tsx:758|Math)|viewer/(slides/|ObsidianBlocks|SheetChartSheet|ImageView|ImageZoomTools))'''
AREA=[(r'firstRun|GettingStarted|HomeAsk|HomeHeader|FolderCards|RecentMinds|/home/','Home and first run'),
(r'components/(agents|ai)/|Privacy|SettingsDialog|SuggestionSettings|UnsavedNotice|SidebarStatus','Settings, privacy, connected AIs'),
(r'meetingPanel|/meetings/|Meeting|CaptureDetails|SharedScreen|Transcript|LevelBars|CallOffers','Meetings'),
(r'Export|ShareDialog|SaveToRow|CitationPlace|WordExport|WordReviewRows|MarkAiText|FileWriteDialog','Export'),
(r'noteAsk|SidebarConversations','A Note\'s conversation'),
(r'components/(all|versions)/|Peek|CiteAs|SidebarMoveTo|InfoPanel|CitedIn|AnnotationsPanel|ReferenceImport|WordImport|DeletePerm|CitationStyle|AddWeb','Library'),
(r'viewer/.*(FileCheck|ItemCard|CitationPick|QuoteStepper)|Claim|Check(?!list)|MarginChecks|NoteHealth|Opinion|ReferencesLine|ReferenceCheck|ScannersText|CitationView|CitationGroup|CitationRun|CiteSearch|CheckWorking','The check and its cards'),
(r'viewer/','Viewer of a Document'),
(r'editor/|MindStyle','The Note\'s editor')]
def area(i):
    for p,n in AREA:
        if re.search(p,i): return n
    return 'Other'

def key(x): return '|'.join([re.sub(r':\d+:\d+$','',x['id']).replace('src/',''),x['component'] or '',x['tag'],x['testid'] or '',','.join(x['keys'][:2])])
c=d['controls']; groups=collections.defaultdict(list)
for x in c.values(): groups[key(x)].append(x)
place=os.path.join(os.path.dirname(os.path.abspath(__file__)),'left.json')
if '--write' in sys.argv:
    out=[]
    for k,xs in groups.items():
        xs=sorted(xs,key=lambda x:int(x['id'].split(':')[1]))
        for n,x in enumerate(xs):
            if not x['pressed'] and not re.search(B,x['id']): out.append({'area':area(x['id']),'key':k,'n':n,'line':x['id'].split(':')[1],'drawn':bool(x['seen'])})
    json.dump(out,open(place,'w'),ensure_ascii=False,indent=1); print('wrote',len(out)); sys.exit()
left=json.load(open(place)); by=collections.defaultdict(list)
for x in left: by[x['area']].append(x)
for name,xs in by.items():
    if only and only not in name.lower(): continue
    lines=[]; done=0
    for x in xs:
        now=sorted(groups.get(x['key'],[]),key=lambda y:int(y['id'].split(':')[1]))
        it=now[x['n']] if x['n']<len(now) else None
        state='gone from the code' if it is None else 'pressed ('+', '.join(it['pressed'])+')' if it['pressed'] else 'on screen, not pressed' if it['seen'] else 'never on screen'
        done+=state.startswith('pressed'); lines.append(f"  {state:24} {(it or {'id':x['key']})['id'].replace('src/','')} {x['key'].split('|')[1]} {x['key'].split('|')[3][:50]} {x['key'].split('|')[4][:60]}")
    print(f"{name}: {done} of {len(xs)} now pressed"); print('\n'.join(sorted(lines)))
print('Commands run by a person in this run:',' '.join(sorted(i for i,v in d['commands'].items() if any(y!='app' for y in v['via']))))
