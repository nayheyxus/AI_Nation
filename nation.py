#!/usr/bin/env python3
"""AI NATION Public Edition entry point.

    python nation.py setup
    python nation.py status
    python nation.py apps
    python nation.py launch control-center
    python nation.py launch aero
    python nation.py chat "In one line, what are you?"
"""

from __future__ import annotations

import sys

from nation.cli import main

if __name__ == "__main__":
    sys.exit(main())
