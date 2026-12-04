"""Observation job routes, plus separately confirmed bounded remediation."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse

from nation_self_eng.doctor_run import DoctorAlreadyRunning, get_controller


def build_router(controller=None):
    router = APIRouter()

    def _ctl():
        return controller or get_controller()

    @router.post("/api/nation/doctor/run")
    def start_run():
        try:
            snap = _ctl().start()
        except DoctorAlreadyRunning as exc:
            return JSONResponse(
                {
                    "detail": "DOCTOR_ALREADY_RUNNING",
                    "run_id": exc.run_id,
                    "state": exc.state,
                },
                status_code=409,
            )
        return JSONResponse(snap, status_code=202)

    @router.get("/api/nation/doctor/run")
    def get_run():
        return _ctl().snapshot(include_report=True)

    from nation_self_eng.doctor_remediation_api import build_router as remediation_router
    router.include_router(remediation_router())
    return router


def default_router():
    return build_router()
