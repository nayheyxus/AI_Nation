"""Bounded trusted-tool process. Never used to launch an input binary.

Windows Job Object hard memory/CPU/affinity bounds and kill-on-close; POSIX
rlimits/process group. Disk cap is monitored, not a filesystem hard quota.
"""
import os, signal, subprocess, time
from pathlib import Path
from .core import Refusal, require

class WindowsJob:
    def __init__(self):
        import ctypes as C
        from ctypes import wintypes as W
        class Basic(C.Structure):
            _fields_=[('process_time',C.c_longlong),('job_time',C.c_longlong),('flags',W.DWORD),('min_ws',C.c_size_t),('max_ws',C.c_size_t),('active',W.DWORD),('affinity',C.c_size_t),('priority',W.DWORD),('scheduling',W.DWORD)]
        class IO(C.Structure):_fields_=[(n,C.c_ulonglong) for n in ('ro','wo','oo','rt','wt','ot')]
        class Extended(C.Structure):_fields_=[('basic',Basic),('io',IO),('process_memory',C.c_size_t),('job_memory',C.c_size_t),('peak_process',C.c_size_t),('peak_job',C.c_size_t)]
        class CPU(C.Structure):_fields_=[('flags',W.DWORD),('rate',W.DWORD)]
        self.C=C;self.k=C.WinDLL('kernel32',use_last_error=True)
        self.k.CreateJobObjectW.argtypes=[C.c_void_p,W.LPCWSTR];self.k.CreateJobObjectW.restype=W.HANDLE
        self.k.SetInformationJobObject.argtypes=[W.HANDLE,C.c_int,C.c_void_p,W.DWORD];self.k.SetInformationJobObject.restype=W.BOOL
        self.k.AssignProcessToJobObject.argtypes=[W.HANDLE,W.HANDLE];self.k.AssignProcessToJobObject.restype=W.BOOL
        self.k.CloseHandle.argtypes=[W.HANDLE];self.k.CloseHandle.restype=W.BOOL
        self.k.TerminateJobObject.argtypes=[W.HANDLE,W.UINT];self.k.TerminateJobObject.restype=W.BOOL
        self.k.QueryInformationJobObject.argtypes=[W.HANDLE,C.c_int,C.c_void_p,W.DWORD,C.c_void_p];self.k.QueryInformationJobObject.restype=W.BOOL
        self.handle=self.k.CreateJobObjectW(None,None);require(bool(self.handle),'JOB_OBJECT_UNAVAILABLE')
        info=Extended();info.basic.flags=0x2000|0x200|0x8|0x10|0x4
        info.basic.active=8;info.basic.affinity=3;info.basic.job_time=120*10000000
        info.job_memory=3*1024**3
        if not self.k.SetInformationJobObject(self.handle,9,C.byref(info),C.sizeof(info)):
            self.close();raise Refusal('JOB_LIMITS_UNAVAILABLE')
        cpu=CPU(1|4,2000)
        if not self.k.SetInformationJobObject(self.handle,15,C.byref(cpu),C.sizeof(cpu)):
            self.close();raise Refusal('CPU_LIMIT_UNAVAILABLE')
    def attach(self,p):
        require(bool(self.k.AssignProcessToJobObject(self.handle,int(p._handle))),'JOB_ASSIGNMENT_FAILED')
        n=self.C.WinDLL('ntdll');n.NtResumeProcess.argtypes=[self.C.c_void_p];n.NtResumeProcess.restype=self.C.c_long
        require(n.NtResumeProcess(int(p._handle))==0,'PROCESS_RESUME_FAILED')
    def close(self):
        if self.handle:self.k.CloseHandle(self.handle);self.handle=None
    def terminate_and_wait(self):
        C=self.C
        class Accounting(C.Structure):
            _fields_=[(n,C.c_longlong) for n in ('user','kernel','period_user','period_kernel')]+[(n,C.c_ulong) for n in ('faults','total','active','terminated')]
        require(bool(self.k.TerminateJobObject(self.handle,1)),'JOB_TERMINATION_FAILED')
        end=time.monotonic()+5
        while True:
            a=Accounting();require(bool(self.k.QueryInformationJobObject(self.handle,1,C.byref(a),C.sizeof(a),None)),'JOB_QUERY_FAILED')
            if a.active==0:return
            require(time.monotonic()<end,'CLEANUP_INCOMPLETE');time.sleep(.02)

def posix_limits():
    import resource
    resource.setrlimit(resource.RLIMIT_CPU,(120,120))
    resource.setrlimit(resource.RLIMIT_AS,(6*1024**3,6*1024**3))
    resource.setrlimit(resource.RLIMIT_FSIZE,(64*1024**2,64*1024**2))
    os.nice(10)
    if hasattr(os,'sched_getaffinity'):os.sched_setaffinity(0,sorted(os.sched_getaffinity(0))[:2])

def run_bounded(argv,cwd,env,cancel,*,wall=120,disk=256*1024**2):
    """Only callers in the trusted adapter construct argv; no HTTP argv input."""
    cwd=Path(cwd);log=cwd/'headless.log';job=None;p=None;reason=None
    try:
        if os.name=='nt':job=WindowsJob()
        with log.open('wb') as out:
            p=subprocess.Popen(argv,cwd=cwd,env=env,stdin=subprocess.DEVNULL,stdout=out,stderr=subprocess.STDOUT,
                **({'creationflags':0x00000004|subprocess.CREATE_NO_WINDOW} if os.name=='nt' else {'start_new_session':True,'preexec_fn':posix_limits}))
            if job:job.attach(p)
            end=time.monotonic()+wall
            while p.poll() is None:
                if cancel.is_set():reason='CANCELLED';break
                if time.monotonic()>end:reason='TIMEOUT';break
                if sum(x.stat().st_size for x in cwd.rglob('*') if x.is_file())>disk:reason='DISK_BUDGET';break
                time.sleep(.05)
            if reason:raise Refusal(reason)
            require(p.returncode==0,'HEADLESS_FAILED')
    finally:
        if job:
            try:job.terminate_and_wait()
            finally:job.close()
        if p:
            if os.name!='nt':
                try:os.killpg(p.pid,signal.SIGKILL)
                except ProcessLookupError:pass
            elif p.poll() is None:p.kill()
            try:p.wait(timeout=5)
            except subprocess.TimeoutExpired:raise Refusal('CLEANUP_INCOMPLETE')
            finally:
                # A retained exception traceback can retain Popen and its process handle.
                # Explicitly release it before reporting terminal cleanup to the caller.
                if os.name=='nt' and getattr(p,'_handle',None):p._handle.Close()
            if os.name=='nt':
                # Windows can signal process exit before pending file I/O handles
                # finish closing. Verify exclusive access before terminal receipt.
                import ctypes as C
                from ctypes import wintypes as W
                k=C.WinDLL('kernel32',use_last_error=True)
                k.CreateFileW.argtypes=[W.LPCWSTR,W.DWORD,W.DWORD,C.c_void_p,W.DWORD,W.DWORD,W.HANDLE];k.CreateFileW.restype=W.HANDLE
                k.CloseHandle.argtypes=[W.HANDLE]
                end=time.monotonic()+5
                while True:
                    h=k.CreateFileW(str(log),0x80000000,0,None,3,0,None)
                    if h!=C.c_void_p(-1).value:k.CloseHandle(h);break
                    require(time.monotonic()<end,'CLEANUP_INCOMPLETE');time.sleep(.02)
