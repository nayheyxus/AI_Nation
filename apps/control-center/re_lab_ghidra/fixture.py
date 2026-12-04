"""Deterministic benign x86-64 ELF, generated as data and NEVER executed.

entry() calls checksum(message); checksum returns first byte + 7.
Symbols and section addresses are deliberately stable for independent analysis.
"""
import struct

def binary():
    base=0x400000
    data=bytearray(0x500)
    text=bytes.fromhex('55 48 89 e5 48 8d 3d f5 00 00 00 e8 10 00 00 00 5d c3')
    data[0x100:0x100+len(text)]=text
    data[0x120:0x127]=bytes.fromhex('0f b6 07 83 c0 07 c3')
    message=b'GHIDRA_R0_BENIGN_FIXTURE\0';data[0x200:0x200+len(message)]=message
    names=b'\0.text\0.rodata\0.symtab\0.strtab\0.shstrtab\0'
    strings=b'\0entry\0checksum\0message\0'
    data[0x240:0x240+len(strings)]=strings
    data[0x280:0x280+len(names)]=names
    symbols=[(0,0,0,0,0,0),(1,0x12,0,1,base+0x100,len(text)),(7,0x12,0,1,base+0x120,7),(16,0x11,0,2,base+0x200,len(message))]
    for i,s in enumerate(symbols):struct.pack_into('<IBBHQQ',data,0x300+i*24,*s)
    sections=[(0,0,0,0,0,0,0,0,0,0),(1,1,6,base+0x100,0x100,0x27,0,0,16,0),(7,1,2,base+0x200,0x200,len(message),0,0,1,0),(15,2,0,0,0x300,96,4,1,8,24),(23,3,0,0,0x240,len(strings),0,0,1,0),(31,3,0,0,0x280,len(names),0,0,1,0)]
    for i,s in enumerate(sections):struct.pack_into('<IIQQQQIIQQ',data,0x380+i*64,*s)
    struct.pack_into('<16sHHIQQQIHHHHHH',data,0,b'\x7fELF\x02\x01\x01'+b'\0'*9,2,62,1,base+0x100,64,0x380,0,64,56,1,64,6,5)
    struct.pack_into('<IIQQQQQQ',data,64,1,5,0,base,base,len(data),len(data),0x1000)
    return bytes(data)

def mock_analysis():
    return {'schema':1,'program':{'processor':'x86','language':'x86:LE:64:default','endianness':'little','image_base':'00400000','format':'Executable and Linking Format (ELF)'},
      'functions':[{'address':'00400100','name':'entry'},{'address':'00400120','name':'checksum'}],
      'symbols':[{'address':'00400100','name':'entry'},{'address':'00400120','name':'checksum'},{'address':'00400200','name':'message'}],
      'strings':[{'address':'00400200','text':'GHIDRA_R0_BENIGN_FIXTURE'}],
      'references':[{'from':'0040010b','to':'00400120','kind':'UNCONDITIONAL_CALL','caller':'00400100','callee':'00400120'},{'from':'00400104','to':'00400200','kind':'DATA','caller':'00400100','callee':None}],
      'decompiled':{'00400100':'int entry(void) { return checksum("GHIDRA_R0_BENIGN_FIXTURE"); }','00400120':'int checksum(char *message) { return (unsigned char)*message + 7; }'},
      'limitations':['SYNTHETIC adapter fixture. This text was not produced by Ghidra.']}
