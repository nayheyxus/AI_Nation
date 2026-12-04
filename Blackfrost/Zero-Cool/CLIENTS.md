# Coding clients and tools

## Aider

The recorded Workshop used **Aider 0.86.2**, Python 3.12, whole-file editing and a small repo map. This configuration is portable. Startup was demonstrated on Scout. Its later CPU runs included both completed and cancelled server requests. That record does not establish a completed Aider edit.

Install Aider 0.86.2 in a local virtual environment (`python -m pip install aider-chat==0.86.2`), then start it from a Git checkout you want to edit. Point `--config` at this kit’s [aider.conf.yml](aider.conf.yml). Aider uses a non-secret placeholder API key for this local server. Use the model ID returned by `/v1/models`. The bundled [model metadata](aider-models.json) describes the 4096-token context used in both profiles.

```sh
export OPENAI_API_BASE=http://127.0.0.1:18090/v1
export OPENAI_API_KEY=none
export LITELLM_LOCAL_MODEL_COST_MAP=True
aider --config /path/to/AI_Nation/Blackfrost/Zero-Cool/aider.conf.yml --model-metadata-file /path/to/AI_Nation/Blackfrost/Zero-Cool/aider-models.json --model openai/zero-cool-mini
```

```powershell
$env:OPENAI_API_BASE = 'http://127.0.0.1:18471/v1'
$env:OPENAI_API_KEY = 'none'
$env:LITELLM_LOCAL_MODEL_COST_MAP = 'True'
aider --config C:/path/to/AI_Nation/Blackfrost/Zero-Cool/aider.conf.yml --model-metadata-file C:/path/to/AI_Nation/Blackfrost/Zero-Cool/aider-models.json --model openai/zero-cool-mini-q4km
```

Start with one small file and one edit request. The server context is 4096 tokens, including instructions, repo map, conversation and reply. If client and runtime are on different hosts, use an existing SSH forward you control, for example `ssh -N -L 18090:127.0.0.1:18090 user@inference-host`. Keep the client pointing at its own loopback address. See [Aider’s OpenAI-compatible API guide](https://aider.chat/docs/llms/openai-compat.html).

## Structured tool calls

The FAT MAN endpoint card records a structured `tool_calls` response with `tool_choice: "required"`. With `"auto"`, the same serving setup returned JSON-shaped text. Send this harmless function schema to check the actual response field.

```sh
curl --max-time 900 -H "Content-Type: application/json" --data-binary "@tool-call.json" http://127.0.0.1:18090/v1/chat/completions
```

Run from the Zero Cool directory and use `curl.exe` on Windows. For Atlas, change the request’s model ID to `zero-cool-mini-q4km` and use port `18471`. Look for `choices[0].message.tool_calls[0].function.name` equal to `convert_units` and parse the function’s serialized JSON arguments. The probe has no tool executor. If you wire up a tool follow-up in your own client, validate the arguments, run the chosen function locally, and return its result using role `tool` with the matching `tool_call_id`.
