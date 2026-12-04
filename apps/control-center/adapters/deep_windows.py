"""Owned, hidden Windows child. Cap before first instruction; die with owner.

Uses the installed Python's Windows process API, without shell execution.
No service, security, global environment, or installed binary modifications.
"""
import ctypes as C
from ctypes import wintypes as W
import os
import subprocess
import threading

GIB = 1024**3


class Memory(C.Structure):
    _fields_ = [('length', W.DWORD), ('load', W.DWORD)] + [
        (n, C.c_ulonglong) for n in
        ('total', 'available', 'commit_limit', 'commit_free', 'vtotal', 'vfree', 'extended')]


def memory():
    m = Memory(); m.length = C.sizeof(m)
    if not C.windll.kernel32.GlobalMemoryStatusEx(C.byref(m)):
        raise OSError('DEEP_MEMORY_OBSERVATION_FAILED')
    return m


class BasicLimits(C.Structure):
    _fields_ = [('ProcessTime', C.c_longlong), ('JobTime', C.c_longlong),
                ('Flags', W.DWORD), ('MinWS', C.c_size_t), ('MaxWS', C.c_size_t),
                ('Active', W.DWORD), ('Affinity', C.c_size_t),
                ('Priority', W.DWORD), ('Scheduling', W.DWORD)]


class JobLimits(C.Structure):
    _fields_ = [('Basic', BasicLimits), ('IO', C.c_ulonglong*6),
                ('ProcessMemory', C.c_size_t), ('JobMemory', C.c_size_t),
                ('PeakProcess', C.c_size_t), ('PeakJob', C.c_size_t)]


class Child:
    def __init__(self, args, cwd, env, log):
        import _winapi as win
        import msvcrt
        self.win = win; self.lock = threading.Lock()
        self.hp = self.job = None
        k = self.k = C.WinDLL('kernel32', use_last_error=True)
        for name, restype, argtypes in (
            ('CreateJobObjectW', W.HANDLE, [C.c_void_p, W.LPCWSTR]),
            ('SetInformationJobObject', W.BOOL, [W.HANDLE, C.c_int, C.c_void_p, W.DWORD]),
            ('AssignProcessToJobObject', W.BOOL, [W.HANDLE, W.HANDLE]),
            ('CloseHandle', W.BOOL, [W.HANDLE]),
            ('SetProcessWorkingSetSizeEx', W.BOOL, [W.HANDLE,C.c_size_t,C.c_size_t,W.DWORD]),
            ('GetProcessWorkingSetSizeEx', W.BOOL, [W.HANDLE,C.POINTER(C.c_size_t),C.POINTER(C.c_size_t),C.POINTER(W.DWORD)]),
            ('ResumeThread', W.DWORD, [W.HANDLE])):
            f = getattr(k,name); f.restype=restype; f.argtypes=argtypes
        ht = None
        try:
            self.job = k.CreateJobObjectW(None,None)
            if not self.job: raise C.WinError(C.get_last_error())
            limits = JobLimits(); limits.Basic.Flags = 0x2000  # KILL_ON_JOB_CLOSE
            if not k.SetInformationJobObject(self.job,9,C.byref(limits),C.sizeof(limits)):
                raise C.WinError(C.get_last_error())
            with open(log,'wb') as out, open(os.devnull,'rb') as inp:
                handles = [msvcrt.get_osfhandle(f.fileno()) for f in (inp,out)]
                si = subprocess.STARTUPINFO(); si.dwFlags = subprocess.STARTF_USESTDHANDLES
                si.hStdInput, si.hStdOutput = handles; si.hStdError = handles[1]
                si.lpAttributeList = {'handle_list': handles}
                for h in handles: os.set_handle_inheritable(h,True)
                try:
                    self.hp, ht, self.pid, _ = win.CreateProcess(args[0],subprocess.list2cmdline(args),
                        None,None,True,subprocess.CREATE_NO_WINDOW|subprocess.BELOW_NORMAL_PRIORITY_CLASS|4,
                        env,str(cwd),si)  # CREATE_SUSPENDED
                finally:
                    for h in handles: os.set_handle_inheritable(h,False)
            if not k.AssignProcessToJobObject(self.job,self.hp): raise C.WinError(C.get_last_error())
            if not k.SetProcessWorkingSetSizeEx(self.hp,64*1024**2,24*GIB,6):
                raise C.WinError(C.get_last_error())
            lo=C.c_size_t(); hi=C.c_size_t(); flags=W.DWORD()
            if not k.GetProcessWorkingSetSizeEx(self.hp,C.byref(lo),C.byref(hi),C.byref(flags)):
                raise C.WinError(C.get_last_error())
            if hi.value != 24*GIB or not flags.value & 4:
                raise RuntimeError('DEEP_CAP_NOT_ENFORCED')
            self.limits = dict(min=lo.value,max=hi.value,flags=flags.value)
            if k.ResumeThread(ht) == 0xFFFFFFFF: raise C.WinError(C.get_last_error())
        except BaseException:
            self.stop(); raise
        finally:
            if ht is not None: win.CloseHandle(ht)

    def alive(self):
        return self.hp is not None and self.win.WaitForSingleObject(self.hp,0) == 258

    def stop(self):
        with self.lock:
            if self.hp is not None:
                if self.alive(): self.win.TerminateProcess(self.hp,0)
                if self.win.WaitForSingleObject(self.hp,10000) != 0:
                    raise RuntimeError('DEEP_STOP_UNCONFIRMED: keep reservation quarantined')
                self.win.CloseHandle(self.hp); self.hp=None
            if self.job:
                self.k.CloseHandle(self.job); self.job=None
