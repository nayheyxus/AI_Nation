"""Closed R1 INVALID_RESPONSE provenance contract. No payload values or messages."""

CC_CODES = {
    'cc.response.model': {'MODEL_FIELD_INVALID', 'MODEL_IDENTITY_MISMATCH'},
    'cc.response.choice': {'CHOICE_INVALID'},
    'cc.response.finish': {'FINISH_FIELD_INVALID', 'INCOMPLETE_GENERATION'},
    'cc.response.content': {'CONTENT_FIELD_INVALID', 'CONTENT_TYPE_INVALID', 'CONTENT_BOUND'},
    'cc.response.json': {'JSON_PARSE_FAILED'},
    'cc.response.actions': {'ACTIONS_STRUCTURE_INVALID', 'ACTION_SCHEMA_INVALID', 'ACTION_POLICY_REFUSED',
                            'CAPABILITY_NOT_TIER0', 'MANAGED_ARGS_FORBIDDEN',
                            'MANAGED_DETAIL_MEMBER_REQUIRED', 'MANAGED_DETAIL_ARGS_FORBIDDEN',
                            'MANAGED_DETAIL_MEMBER_BLANK', 'MEMBER_ARG_FORBIDDEN'},
}
# Keys are exact existing fixed validator identifiers, never arbitrary exception
# strings. Values are independent wire constants. Unknown exceptions use a fixed
# type category; no exception text is forwarded or retained.
MODULE_CODES = {
    'INVALID_FIELDS': 'FIELDS_INVALID', 'TEXT_BOUND': 'TEXT_BOUND',
    'PRIVATE_REASONING_REFUSED': 'PRIVATE_REASONING_REFUSED',
    'LIST_BOUND': 'LIST_BOUND', 'INVALID_ID': 'REFERENCE_ID_INVALID',
    'DUPLICATE_REF': 'REFERENCE_DUPLICATE', 'EVIDENCE_NOT_IN_CASE': 'EVIDENCE_NOT_IN_CASE',
    'REF_NOT_IN_CASE': 'REFERENCE_NOT_IN_CASE', 'REF_NOT_ADMITTED': 'REFERENCE_NOT_ADMITTED',
    'TRUTH_CLASS': 'TRUTH_CLASS_INVALID', 'OBSERVED_INTERPRETATION_REFUSED': 'OBSERVED_INTERPRETATION_REFUSED',
    'HYPOTHESIS_STATUS': 'HYPOTHESIS_STATUS_INVALID', 'VERDICT': 'VERDICT_INVALID',
    'RESPONSE_BOUND': 'RESPONSE_BOUND', 'REQUEST_TERMINAL': 'REQUEST_TERMINAL',
    'IDENTITY_REQUEST': 'IDENTITY_REQUEST_MISMATCH', 'REQUEST_KIND': 'REQUEST_KIND_INVALID',
    'REQUEST_NOT_IN_CASE': 'REQUEST_NOT_IN_CASE', 'CAPABILITY_REFUSED': 'CAPABILITY_REFUSED',
    'MEMBER_ARG': 'MEMBER_ARG_REFUSED',
    'COMPARISON_REQUIRED_ONLY_FOR_CHALLENGE': 'COMPARISON_CHALLENGE_MISMATCH',
    'SECOND_ANALYST_REQUIRED': 'SECOND_ANALYST_REQUIRED',
}
# Pairs are location-specific, not a Cartesian product of known strings.
_NATIVE = {'TYPE_INVALID', 'FIELD_MISSING', 'ITEM_MISSING', 'VALUE_INVALID', 'TEXT_ENCODING_INVALID'}
_TEXT = {'TEXT_BOUND', 'PRIVATE_REASONING_REFUSED'}
_REFS = {'LIST_BOUND', 'REFERENCE_ID_INVALID', 'REFERENCE_DUPLICATE',
         'EVIDENCE_NOT_IN_CASE', 'REFERENCE_NOT_IN_CASE', 'REFERENCE_NOT_ADMITTED'}
MODULE_LOCATIONS = {
    'complete': {'RESPONSE_BOUND', 'REQUEST_TERMINAL', 'IDENTITY_REQUEST_MISMATCH',
                 'COMPARISON_CHALLENGE_MISMATCH', 'SECOND_ANALYST_REQUIRED'},
    'envelope': {'FIELDS_INVALID'},
    'identity': {'FIELDS_INVALID'} | _TEXT,
    'request': {'REFERENCE_ID_INVALID', 'REQUEST_KIND_INVALID', 'REQUEST_NOT_IN_CASE'},
    'response': {'FIELDS_INVALID', 'OBSERVED_INTERPRETATION_REFUSED'},
    'answer': _TEXT, 'claims': {'LIST_BOUND'}, 'claim': {'FIELDS_INVALID'},
    'claim.text': _TEXT, 'claim.truth': {'TRUTH_CLASS_INVALID'}, 'claim.evidence': _REFS,
    'evidence.integrity': set(),
    'unknown_refs': _REFS, 'hypothesis_refs': _REFS,
    'actions': {'LIST_BOUND'}, 'action': {'FIELDS_INVALID', 'CAPABILITY_REFUSED', 'MEMBER_ARG_REFUSED'},
    'action.args': {'FIELDS_INVALID'}, 'action.arg_text': _TEXT, 'action.artifact': _REFS,
    'action.parameters': set(), 'action.parameters.undeclared': set(), 'action.parameters.member': set(),
    'unknowns': {'LIST_BOUND'}, 'unknown': {'FIELDS_INVALID'}, 'unknown.question': _TEXT, 'unknown.evidence': _REFS,
    'hypotheses': {'LIST_BOUND'}, 'hypothesis': {'FIELDS_INVALID'}, 'hypothesis.title': _TEXT,
    'hypothesis.next_test': _TEXT, 'hypothesis.status': {'HYPOTHESIS_STATUS_INVALID'},
    'hypothesis.reference': _REFS, 'hypothesis.evidence': _REFS, 'hypothesis.unknown': _REFS,
    'human_request': {'FIELDS_INVALID'}, 'human_request.instruction': _TEXT,
    'comparison': {'FIELDS_INVALID'}, 'comparison.verdict': {'VERDICT_INVALID'},
    'comparison.wording': _TEXT, 'comparison.unknowns': {'LIST_BOUND'},
    'comparison.unknown': _TEXT, 'comparison.evidence': _REFS,
}
ALLOWED = {**CC_CODES, **{'re_lab.'+stage: frozenset(codes | _NATIVE)
                        for stage, codes in MODULE_LOCATIONS.items()}}


def safe_validation(value):
    """Return a fresh pair or None. Unknown/malformed/extra data stays generic."""
    if not isinstance(value, dict) or set(value) != {'stage', 'code'}:
        return None
    stage, code = value['stage'], value['code']
    if not isinstance(stage, str) or not isinstance(code, str):
        return None
    if code not in ALLOWED.get(stage, ()):
        return None
    return {'stage': stage, 'code': code}
