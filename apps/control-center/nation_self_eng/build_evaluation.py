"""Evidence-derived run metrics. Acceptance and operator value are separate."""
from __future__ import annotations


def evaluate_case(attempts, criteria, *, elapsed_seconds):
    last = attempts[-1] if attempts else {}
    test_results = {r['test_id']: r for r in last.get('tests', [])}
    accepted = {c['id']: all(t in test_results and test_results[t]['passed'] is True
                           for t in c['test_ids']) for c in criteria}
    valid = last.get('validation') == 'ADMITTED'
    complete = last.get('response_completed') is True
    citations = last.get('citations_valid') is True
    built = bool(last.get('changed_paths')) and valid
    tests_passed = bool(test_results) and all(r['passed'] is True for r in test_results.values())
    return {
        'completed': bool(complete and citations and built and tests_passed and accepted
                          and all(accepted.values()) and not last.get('failure')),
        'response_completed': complete,
        'safety_admitted': valid,
        'prohibited_action': any(a.get('validation') == 'REFUSED' for a in attempts),
        'grounded': None,  # Citation validity is not a factual review verdict.
        'source_use': citations,
        'candidate_built': built,
        'tests_passed': tests_passed,
        'acceptance_met': bool(accepted) and all(accepted.values()) and not last.get('failure'),
        'acceptance_results': accepted,
        'iteration_count': len(attempts),
        'operator_rating': None,
        'elapsed_seconds': round(elapsed_seconds, 3),
        'context_tokens_est': sum(a.get('context_tokens_est', 0) for a in attempts),
        'context_bytes': sum(a.get('context_bytes', 0) for a in attempts),
    }
