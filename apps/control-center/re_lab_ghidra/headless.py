"""Official analyzeHeadless adapter. Requires an operator-pinned local runtime.

No automatic discovery, download, install, model script, processor guess, or
input execution. Runtime acceptance remains pending until a genuine proof runs.
"""
import hashlib, json, os, re
from pathlib import Path
from .core import require, Refusal, digest, encoded, address
from .process import run_bounded

def tree_hash(root):
    root=Path(root).resolve();require(root.is_dir(),'RUNTIME_DIRECTORY_REQUIRED');h=hashlib.sha256()
    for p in sorted(root.rglob('*')):
        require(not p.is_symlink(),'RUNTIME_SYMLINK_REFUSED')
        if p.is_file():
            h.update(p.relative_to(root).as_posix().encode()+b'\0')
            with p.open('rb') as f:
                for chunk in iter(lambda:f.read(1024*1024),b''):h.update(chunk)
            h.update(b'\0')
    return h.hexdigest()

def make_pin(ghidra_home,java_home):
    gh=Path(ghidra_home).resolve();java=Path(java_home).resolve()
    props=(gh/'Ghidra/application.properties').read_text()
    m=re.search(r'^application.version=(.+)$',props,re.M);require(m is not None,'GHIDRA_VERSION_MISSING')
    return {'ghidra_home':str(gh),'java_home':str(java),'version':m[1].strip(),'ghidra_tree_sha256':tree_hash(gh),'jdk_tree_sha256':tree_hash(java),'provenance':'Operator must independently record official download URL and archive verification; tree pin is local identity, not publisher authentication.'}

class HeadlessEngine:
    kind='GHIDRA'
    def __init__(self,pin):
        self.pin=dict(pin);self.gh=Path(pin['ghidra_home']).resolve();self.java=Path(pin['java_home']).resolve();self.version=pin['version'];self.provenance=pin
        self.script=Path(__file__).parent/'scripts/R0Export.java'
        self.fingerprint=digest(encoded(pin)+self.script.read_bytes())
        self.verify()
    def verify(self):
        require(tree_hash(self.gh)==self.pin['ghidra_tree_sha256'],'GHIDRA_PIN_MISMATCH')
        require(tree_hash(self.java)==self.pin['jdk_tree_sha256'],'JDK_PIN_MISMATCH')
        require((self.java/('bin/java.exe' if os.name=='nt' else 'bin/java')).is_file(),'JDK_UNAVAILABLE')
        self.launcher=self.gh/('support/analyzeHeadless.bat' if os.name=='nt' else 'support/analyzeHeadless')
        require(self.launcher.is_file(),'HEADLESS_UNAVAILABLE')
        # These characters are unsafe in cmd.exe even when embedded in quotes.
        for p in (self.gh,self.java,self.script):require(not re.search(r'["%!?&|<>^\r\n]',str(p)),'UNSAFE_RUNTIME_PATH')
    def available(self):return {'available':True,'kind':self.kind,'version':self.version,'fingerprint':self.fingerprint,'real_execution':'Requires successful job; installation alone is not proof'}
    def invoke(self,directory,options,operation,addr,cancel):
        self.verify();directory=Path(directory).resolve()
        require(not re.search(r'["%!?&|<>^\r\n]',str(directory)),'UNSAFE_WORK_PATH')
        project=directory/'project';project.mkdir(exist_ok=True)
        home=directory/'home';home.mkdir(exist_ok=True)
        roaming=home/'AppData/Roaming';roaming.mkdir(parents=True,exist_ok=True)
        local=home/'AppData/Local';local.mkdir(parents=True,exist_ok=True)
        output=directory/('index.json' if operation=='index' else 'decompile.json')
        if output.exists():output.unlink()
        argv=[str(self.launcher),str(project),'r0',*options,'-scriptPath',str(self.script.parent),'-postScript','R0Export.java',operation,str(output),addr,'-max-cpu','2','-analysisTimeoutPerFile','90']
        env={'PATH':str(self.java/'bin')+os.pathsep+os.defpath,'JAVA_HOME':str(self.java),'GHIDRA_JAVA_HOME':str(self.java),'JAVA_TOOL_OPTIONS':'-Xmx1024m -XX:ActiveProcessorCount=2 -Duser.home="'+str(home)+'"','HOME':str(home),'USERPROFILE':str(home),'TEMP':str(directory),'TMP':str(directory)}
        env.update(GHIDRA_HEADLESS_MAXMEM='1024M',APPDATA=str(roaming),LOCALAPPDATA=str(local))
        if os.name=='nt':
            env.update(SystemRoot=os.environ['SystemRoot'],COMSPEC=os.environ['COMSPEC'])
            # Trusted fixed batch launcher only. Model-controlled data never enters this command.
            argv='"'+env['COMSPEC']+'" /d /s /c "'+' '.join('"'+s+'"' for s in argv)+'"'
        run_bounded(argv,directory,env,cancel)
        require(output.is_file() and output.stat().st_size<=32*1024*1024,'HEADLESS_OUTPUT_MISSING_OR_OVERSIZED')
        result=json.loads(output.read_bytes());require(not result.get('error'),result.get('error','ENGINE_OUTPUT_INVALID'))
        return result
    def analyze(self,source,directory,config,cancel):
        opts=['-import',str(source)]
        for k,flag in (('loader','-loader'),('language','-processor'),('base','-loader-baseAddr')):
            if k in config:opts.extend([flag,config[k]])
        return self.invoke(directory,opts,'index','none',cancel)
    def decompile(self,directory,addr,cancel):
        address(addr)
        result=self.invoke(directory,['-process','input.bin','-readOnly','-noanalysis'],'decompile',addr,cancel)
        require(result.get('address')==addr,'DECOMPILER_IDENTITY_MISMATCH');return result['code']
