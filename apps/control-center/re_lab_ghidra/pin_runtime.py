"""Read local installation bytes and create a local identity pin, without running it.
Publisher/download verification remains the installer's responsibility.
"""
import argparse,json
from pathlib import Path
from .headless import make_pin

def main():
    p=argparse.ArgumentParser();p.add_argument('--ghidra-home',required=True);p.add_argument('--java-home',required=True);p.add_argument('--out',required=True);a=p.parse_args()
    output=Path(a.out).resolve()
    if output.exists():raise SystemExit('Refusing to overwrite an existing runtime pin')
    pin=make_pin(a.ghidra_home,a.java_home)
    with output.open('x',encoding='utf8') as f:json.dump(pin,f,indent=2);f.write('\n')
    print(str(output))
if __name__=='__main__':main()
