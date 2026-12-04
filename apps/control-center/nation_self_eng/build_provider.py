"""Bounded local completion with explicit finish status for code generation."""
from __future__ import annotations

from node_reservation import guarded_endpoint

import json
import time
import urllib.request
from dataclasses import dataclass, field

from nation_self_eng.provider import _read_bounded, _extract_text
from nation_self_eng import model_provenance


@dataclass
class BuildReply:
    text: str = ''
    model: str = ''
    provider: str = 'local_openai'
    finish_reason: str | None = None
    usage: dict = field(default_factory=dict)
    elapsed_seconds: float = 0
    error: str | None = None

    @property
    def completed(self):
        return not self.error and self.finish_reason == 'stop' and bool(self.text.strip())


class LocalBuildProvider:
    def __init__(self, *, base_url, model, timeout_seconds=240, template_options=None):
        if not 1 <= timeout_seconds <= 300:
            raise ValueError('completion_deadline_must_be_1_to_300_seconds')
        self.base_url, self.model = base_url.rstrip('/'), model
        self.timeout_seconds = timeout_seconds
        self.template_options = template_options

    @guarded_endpoint(lambda self, *a, **k: self.base_url)
    def complete(self, messages, *, max_tokens):
        started = time.monotonic()
        started_at = model_provenance._now()
        endpoint = self.base_url + '/chat/completions'
        payload = {'model': self.model, 'messages': messages, 'max_tokens': max_tokens,
                   'temperature': 0, 'stream': False, 'response_format': {'type': 'json_object'}}
        if self.template_options is not None:
            payload['chat_template_kwargs'] = self.template_options
        req = urllib.request.Request(endpoint,
            data=json.dumps(payload).encode(), headers={'Content-Type': 'application/json'}, method='POST')
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_seconds) as response:
                payload = json.loads(_read_bounded(response).decode('utf-8'))
            text, usage, model = _extract_text(payload)
            reply = BuildReply(text=text, model=model or self.model, usage=usage,
                finish_reason=payload['choices'][0].get('finish_reason'), elapsed_seconds=time.monotonic()-started)
            model_provenance.record(provider=reply.provider, endpoint=endpoint,
                requested_model=self.model, returned_model=reply.model,
                response_id=payload.get('id') if isinstance(payload.get('id'), str) else None,
                started_at=started_at, elapsed_seconds=reply.elapsed_seconds, usage=usage,
                finish_reason=reply.finish_reason, error=reply.error)
            return reply
        except Exception as exc:
            reply = BuildReply(model=self.model, error=type(exc).__name__ + ': ' + str(exc),
                              elapsed_seconds=time.monotonic()-started)
            model_provenance.record(provider=reply.provider, endpoint=endpoint,
                requested_model=self.model, returned_model=None, started_at=started_at,
                elapsed_seconds=reply.elapsed_seconds, finish_reason=None, error=reply.error)
            return reply
