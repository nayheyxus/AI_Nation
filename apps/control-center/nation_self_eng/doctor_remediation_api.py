"""Closed Doctor request schema: no client-selected operation or destination."""
from typing import Literal
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from nation_self_eng.doctor_remediation import Refused, get_service


class PreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    remediation_id: Literal["REPAIR_ENGINE", "VERIFY_INFERENCE"]
    node: Literal["X1", "MSI", "DESKTOP", "MAC"]
    fingerprint: str = Field(pattern=r"^[0-9a-f]{64}$")


class ConfirmRequest(PreviewRequest):
    confirmation_token: str = Field(min_length=20, max_length=64)
    confirmed: StrictBool


def build_router(service=None):
    router = APIRouter(prefix="/api/nation/doctor/remediation")

    @router.post("/preview")
    def preview(body: PreviewRequest):
        try:
            return (service or get_service()).preview(body.node, body.remediation_id, body.fingerprint)
        except Refused as exc:
            raise HTTPException(409, detail=str(exc)) from exc

    @router.post("/confirm")
    def confirm(body: ConfirmRequest):
        try:
            return (service or get_service()).confirm(body.node, body.remediation_id,
                body.fingerprint, body.confirmation_token, body.confirmed)
        except Refused as exc:
            raise HTTPException(409, detail=str(exc)) from exc

    return router
