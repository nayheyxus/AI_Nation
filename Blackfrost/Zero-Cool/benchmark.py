"""Replay the Project Zero coding or short-text prompt against llama-server."""
import argparse
import json
from pathlib import Path
import time
import urllib.request


PROMPTS = {
    "text": ("In three sentences, explain what a hash table is and why lookups are usually O(1).", 600),
    "code": (
        "Write a Python module containing a function `merge_intervals(intervals: list[list[int]]) -> list[list[int]]` "
        "that merges overlapping closed intervals and returns them sorted by start. Touching intervals like [1,2] and [2,3] must merge. "
        "Empty input returns []. Do not mutate the input. Then write pytest tests in the same code block (functions named test_*) covering: "
        "empty input, a single interval, unsorted input, nested intervals, touching intervals, and non-overlapping intervals. "
        "Return exactly one ```python fenced code block containing both the function and the tests, and nothing else.",
        2048,
    ),
}


def benchmark(args):
    prompt, max_tokens = PROMPTS[args.task]
    body = {
        "model": args.model,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": 0.0,
        "stream": True,
        "chat_template_kwargs": {"reasoning_effort": "low"},
        "stream_options": {"include_usage": True},
    }
    request = urllib.request.Request(
        args.endpoint.rstrip("/") + "/chat/completions",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
    )
    start = time.perf_counter()
    first_token = None
    parts = []
    timings = usage = finish = None
    complete = False
    with urllib.request.urlopen(request, timeout=args.timeout) as response:
        for raw_line in response:
            line = raw_line.decode().strip()
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                complete = True
                break
            event = json.loads(data)
            if event.get("error"):
                raise RuntimeError(str(event["error"]))
            timings = event.get("timings") or timings
            usage = event.get("usage") or usage
            for choice in event.get("choices") or []:
                delta = choice.get("delta") or {}
                content = delta.get("content")
                if first_token is None and (content or delta.get("reasoning_content")):
                    first_token = time.perf_counter() - start
                if content:
                    parts.append(content)
                finish = choice.get("finish_reason") or finish
    if not complete or not finish or first_token is None:
        raise RuntimeError("Incomplete stream or no generated tokens received")
    result = {
        "task": args.task,
        "model": args.model,
        "ttft_s": round(first_token, 3),
        "wall_s": round(time.perf_counter() - start, 3),
        "finish_reason": finish,
        "timings": timings,
        "usage": usage,
    }
    return result, "".join(parts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("task", choices=PROMPTS)
    parser.add_argument("--endpoint", default="http://127.0.0.1:18471/v1")
    parser.add_argument("--model", default="zero-cool-mini-q4km")
    parser.add_argument("--timeout", type=float, default=900)
    parser.add_argument("--output", type=Path, help="save the completion text to a new file")
    args = parser.parse_args()
    result, content = benchmark(args)
    print(json.dumps(result, indent=2))
    if args.output:
        with args.output.open("x", encoding="utf-8") as output:
            output.write(content + "\n")
    else:
        print(content)


if __name__ == "__main__":
    main()
