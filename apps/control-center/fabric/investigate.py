"""R1-F graph: independent limits; approved rendering scopes remain exact."""
import math

from fabric import graph as G, templates as T
from fabric.contracts import LIMITS
from fabric.prompts import SYSTEM_TEMPLATES

ENVELOPE_BYTES = 1800
OUTPUT_BYTES = {"A": 700, "B": 700, "C": 1600}
OUTPUT_TOKENS = {"A": 512, "B": 256, "C": 512}
CAPACITY = {"A": 8192, "B": 4096, "C": 8192}


def build(envelope):
    text = envelope.get("text")
    if not isinstance(text, str) or not 1 <= len(text.encode("utf-8")) <= ENVELOPE_BYTES:
        raise T.TemplateRefusal("TEMPLATE_PARAM_INVALID", "investigation envelope exceeds 1800 bytes")
    if envelope.get("system_text"):
        raise T.TemplateRefusal("TEMPLATE_PARAM_INVALID", "approved empty envelope system required")
    # Fresh pure skeleton, never mutate the REFINE graph or its operating point.
    sk = T._skeleton("REFINE")
    graph = {"schema": "sb.graph/v1", "template": "INVESTIGATE",
             "graph_id": "g_investigate_r1f", "deadline_s": 300,
             "timing": {"selection_budget_s": 10.0, "selection_budget_basis": "DECLARED", "tolerance_s": 1.0},
             "input": {"envelope_ref": envelope["envelope_ref"], "input_bytes": len(text.encode("utf-8"))},
             **sk, "assumptions": []}
    for node in graph["nodes"]:
        nid = node["id"]
        node["fallback"] = []
        node["limits"].update(max_output_tokens=OUTPUT_TOKENS[nid], max_output_bytes=OUTPUT_BYTES[nid],
                              max_wire_bytes=1048576)
        bounded = []
        for inp in node["prompt"]["inputs"]:
            inp["max_bytes"] = graph["input"]["input_bytes"] if inp["ref"] == "$input" else 700
            if inp["ref"] != "$input":
                bounded.append(inp["ref"])
        graph["assumptions"].append({
            "node": nid, "kind": "CAPACITY", "capacity_tokens": CAPACITY[nid],
            "capacity_basis": "ASSUMED_FOR_EXPANSION", "overhead_tokens_upper": 256,
            "tokenizer_bound": "TOKENS_LE_UTF8_BYTES",
            "system_template_bytes": SYSTEM_TEMPLATES[node["prompt"]["system_template"]]["bytes"],
            "input_bytes": graph["input"]["input_bytes"], "framing_bytes_per_input": 256,
            "output_reserve_tokens": OUTPUT_TOKENS[nid], "bounded_inputs": bounded,
            "per_input_max_bytes": 700 if bounded else 0, "revalidate": "AGAINST_SELECTED_OFFER"})
    total, _, _ = G.wcet(graph)
    graph["deadline_s"] = max(math.ceil(total - 1e-9), max(max(G.attempt_timeouts(n)) for n in graph["nodes"]))
    if graph["deadline_s"] > LIMITS["MAX_DEADLINE_S"]:
        raise T.TemplateRefusal("TEMPLATE_DEADLINE_INFEASIBLE", "graph exceeds bounded deadline")
    checked = T.validate(graph)
    if not checked["ok"]:
        raise T.TemplateRefusal(checked["code"], checked["detail"])
    return graph


def scoped_offers(offers):
    """Restrict, never grant, roles; also applied to dispatch-time refreshes."""
    allowed = {"MSI": {"GENERAL", "SYNTHESIZER"}, "X1": {"CRITIC"}}
    return [{**o, "roles": [r for r in o["roles"] if r["role"] in allowed[o["node"]]]}
            for o in offers if o.get("node") in allowed]
