"""AI NATION Doctor + Engineer Foundation R0.

Observation-only Doctor and proposal-only Engineer. No production mutation
authority, no Control Center UI rewrite, no service actions.
"""
from nation_self_eng.contract import DOCTOR_CONTRACT, ENGINEER_CONTRACT
from nation_self_eng.doctor import diagnose
from nation_self_eng.engineer import propose

__all__ = ["DOCTOR_CONTRACT", "ENGINEER_CONTRACT", "diagnose", "propose"]
