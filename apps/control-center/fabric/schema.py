"""Minimal, deterministic JSON-Schema (2020-12 subset) interpreter.

Supported keywords: $ref (local "#/$defs/..."), type, const, enum, properties,
required, additionalProperties (bool), items, minItems, maxItems, uniqueItems,
minimum, maximum, exclusiveMinimum, minLength, maxLength, pattern (search
semantics, like JSON Schema), oneOf, anyOf.

Anything else in a schema is a programming error and raises ValueError, so an
authoritative schema can never silently contain an unenforced keyword.
"""
from __future__ import annotations

import re
from typing import Any

_SUPPORTED = frozenset({
    "$schema", "$id", "$defs", "$ref", "title", "description", "type", "const", "enum",
    "properties", "required", "additionalProperties", "items", "minItems", "maxItems",
    "uniqueItems", "minimum", "maximum", "exclusiveMinimum", "minLength", "maxLength",
    "pattern", "oneOf", "anyOf",
})


def _type_ok(value: Any, name: str) -> bool:
    if name == "object":
        return isinstance(value, dict)
    if name == "array":
        return isinstance(value, list)
    if name == "string":
        return isinstance(value, str)
    if name == "boolean":
        return isinstance(value, bool)
    if name == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if name == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if name == "null":
        return value is None
    raise ValueError(f"unsupported type {name!r}")


def _resolve(ref: str, root: dict) -> dict:
    if not ref.startswith("#/$defs/"):
        raise ValueError(f"unsupported $ref {ref!r}")
    return root["$defs"][ref[len("#/$defs/"):]]


def first_error(instance: Any, schema: dict, root: dict | None = None, path: str = "$") -> str | None:
    """Return a human-readable description of the first violation, or None."""
    root = schema if root is None else root
    unknown = set(schema) - _SUPPORTED
    if unknown:
        raise ValueError(f"schema at {path} uses unsupported keywords {sorted(unknown)}")
    if "$ref" in schema:
        return first_error(instance, _resolve(schema["$ref"], root), root, path)
    if "type" in schema:
        types = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
        if not any(_type_ok(instance, t) for t in types):
            return f"{path}: expected {'/'.join(types)}"
    if "const" in schema and not (instance == schema["const"] and type(instance) is type(schema["const"])):
        return f"{path}: expected const {schema['const']!r}"
    if "enum" in schema and not any(instance == e and type(instance) is type(e) for e in schema["enum"]):
        return f"{path}: {instance!r} not in enum"
    if isinstance(instance, dict):
        props = schema.get("properties", {})
        for key in schema.get("required", []):
            if key not in instance:
                return f"{path}: missing required {key!r}"
        if schema.get("additionalProperties") is False:
            extra = sorted(set(instance) - set(props))
            if extra:
                return f"{path}: unexpected properties {extra}"
        for key, sub in props.items():
            if key in instance:
                err = first_error(instance[key], sub, root, f"{path}.{key}")
                if err:
                    return err
    if isinstance(instance, list):
        if "minItems" in schema and len(instance) < schema["minItems"]:
            return f"{path}: fewer than {schema['minItems']} items"
        if "maxItems" in schema and len(instance) > schema["maxItems"]:
            return f"{path}: more than {schema['maxItems']} items"
        if schema.get("uniqueItems"):
            seen = []
            for item in instance:
                if item in seen:
                    return f"{path}: duplicate item {item!r}"
                seen.append(item)
        if "items" in schema:
            for i, item in enumerate(instance):
                err = first_error(item, schema["items"], root, f"{path}[{i}]")
                if err:
                    return err
    if _type_ok(instance, "number"):
        if "minimum" in schema and instance < schema["minimum"]:
            return f"{path}: below minimum {schema['minimum']}"
        if "maximum" in schema and instance > schema["maximum"]:
            return f"{path}: above maximum {schema['maximum']}"
        if "exclusiveMinimum" in schema and instance <= schema["exclusiveMinimum"]:
            return f"{path}: not above {schema['exclusiveMinimum']}"
    if isinstance(instance, str):
        if "minLength" in schema and len(instance) < schema["minLength"]:
            return f"{path}: shorter than {schema['minLength']}"
        if "maxLength" in schema and len(instance) > schema["maxLength"]:
            return f"{path}: longer than {schema['maxLength']}"
        if "pattern" in schema and not re.search(schema["pattern"], instance):
            return f"{path}: does not match {schema['pattern']!r}"
    if "oneOf" in schema:
        matches = [s for s in schema["oneOf"] if first_error(instance, s, root, path) is None]
        if len(matches) != 1:
            return f"{path}: matches {len(matches)} of oneOf (exactly 1 required)"
    if "anyOf" in schema:
        if not any(first_error(instance, s, root, path) is None for s in schema["anyOf"]):
            return f"{path}: matches none of anyOf"
    return None
