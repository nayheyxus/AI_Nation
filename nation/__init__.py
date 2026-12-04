"""AI NATION Public Edition — the portable nation layer.

Frontier (`frontier/`) is the console. This package holds the nation-level
configuration, the first-run setup, the application inventory and the launcher
for the graphical applications. It adds no new inference path: every model call
in the graphical applications is made by the application itself, against the
endpoint the operator named.
"""

from __future__ import annotations

from . import apps, config, inference, launch, wizard

__all__ = ["apps", "config", "inference", "launch", "wizard"]
