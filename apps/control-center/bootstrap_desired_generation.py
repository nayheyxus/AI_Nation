"""Explicit operator bootstrap; never imported or invoked by admission."""
import argparse
import json
import cc_config
from adapters import desired_generation_memory as memory
from adapters.reins import _token
from external_execution import POLICY


def run(node, *, enroll=False):
    profile = next((p for p in cc_config.node_definitions() if p['id'] == node), None)
    if profile is None or profile.get('external_admission') != POLICY:
        raise memory.GenerationError('EXTERNAL_NODE_NOT_CONFIGURED')
    authority = profile['reins_url']
    observation = memory.read_desired(node, authority, _token())
    return memory.bootstrap(observation, node, authority, enroll=enroll)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node', required=True)
    parser.add_argument('--first-enrollment', action='store_true',
        help='Explicitly attest this is first enrollment, never recovery of lost state')
    args = parser.parse_args()
    print(json.dumps(run(args.node, enroll=args.first_enrollment), sort_keys=True))


if __name__ == '__main__':
    main()
