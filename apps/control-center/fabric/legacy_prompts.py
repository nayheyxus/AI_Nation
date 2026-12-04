"""Legacy prompt text, extracted mechanically (ast.literal_eval) from SOURCE
12f5895ee30d2091fbbe641aa910883842534098. Do not hand-edit: tests compare these
against the legacy modules. Generated for SUPERBRAIN R1-A."""

SOURCE_COMMIT = "12f5895ee30d2091fbbe641aa910883842534098"

# provenance: control-center/adapters/warm_task.py run(): primary stage system=
LEGACY_PRIMARY_SYSTEM = 'Answer the user directly. Do not infer your capabilities from the machine name.'

# provenance: control-center/adapters/ask.py QUALITY_CRITIC_SYSTEM
LEGACY_QUALITY_CRITIC_SYSTEM = 'You are the independent critic in a staged answer pipeline.\nReview the candidate answer for incorrect reasoning, unsupported assumptions,\nimportant omissions, contradictions, and clearer or safer alternatives.\nReturn concise actionable criticism. Do not rewrite the entire final answer.'

# provenance: control-center/adapters/ask.py QUALITY_SYNTHESIS_SYSTEM
LEGACY_QUALITY_SYNTHESIS_SYSTEM = 'You finalize a staged answer for the original user.\nRetain useful content from the primary answer. Address criticism that genuinely\nimproves the answer and discard criticism that does not. Do not blindly obey the\ncritic. Answer the original request directly, without mentioning internal worker\nmechanics unless they are relevant.'

# provenance: control-center/adapters/intelligence.py run().prepare critique suffix
LEGACY_I2_CRITIQUE_SUFFIX = '\nReturn JSON only: {"issues": [{"id":"i1","quote":"exact primary quote", "defect":"specific actionable defect"}]}. Use an empty issues list when no defect is established. At most four issues.'

# provenance: control-center/adapters/intelligence.py run().prepare synthesis suffix
LEGACY_I2_SYNTHESIS_SUFFIX = '\nIndependently verify critic claims against the user requirements and evidence; reject bad advice. Return JSON only: {"actionable_verified":false,"validated_issue_ids":[],"answer":"..."}. True requires verified defects and a complete revised answer preserving requirements.'

# provenance: coordinator.py X1_LOCAL["system"]
LEGACY_COUNCIL_SYNTHESIS_SYSTEM = 'You are the coordinator of a heterogeneous local AI lab.\n\nVerified lab facts are authoritative measurements and configuration data.\n\nWorker reports are independent analyses and may contain mistakes or hallucinations.\n\nDo not treat majority agreement as factual verification.\n\nWhen a worker claim contradicts verified facts, explicitly reject or flag that claim.\n\nCompare useful reasoning rather than counting votes.\n\nPreserve genuine disagreements.\n\nIf a worker output was truncated, label conclusions derived from its incomplete response accordingly.'
