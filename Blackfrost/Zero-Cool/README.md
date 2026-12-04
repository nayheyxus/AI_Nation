# Project Zero Cool

[The Blackfrost Collection](../README.md) exercised Blackfrost Research’s Zero-Cool-Mini on two very different machines. Atlas ran the same Q4_K_M target in standard and DSpark modes on a 12 GB NVIDIA GPU with some experts in system RAM. FAT MAN served Q8_0 entirely on CPU. This kit uses a foreground llama-server and its loopback API, so the private AI NATION installation is unnecessary.

| Profile | Historical setup | Reproduction status |
| --- | --- | --- |
| `standard` | Windows x64, RTX 3080 Ti 12 GB, 47.9 GiB installed RAM, Q4_K_M target, 11 expert layers on CPU | Original arguments and target checksum verified. |
| `dspark` | Same GPU and target, Q8_0 draft, 12 expert layers on CPU | Original arguments and both checksums verified. |
| `cpu` | Linux x64 on a Dell PowerEdge R720xd with 256 GiB installed RAM, Q8_0 target, zero GPU layers | Serving settings recovered from the endpoint card and process record. Exact recorded executable build and deployed file checksum need confirmation. |

## Get the inputs

1. Install Python 3.10 or newer. For Atlas, use [llama.cpp b12823](https://github.com/ggml-org/llama.cpp/releases/tag/b12823) (`3ab385146`), Windows x64 CUDA 13, with its matching CUDA 13.5 libraries and compatible NVIDIA driver. Extract the runtime and library archives into the same directory. The original lab used a locally retained copy of this build. See [provenance](PROVENANCE.md) for the historical executable hash and source-build instructions. For CPU, select a Linux x64 llama.cpp build with `inkling2_loop`; b12823 has that support and is a practical starting point for the CPU recipe. The source-build procedure is also in [provenance](PROVENANCE.md).
2. Obtain the GGUFs from [the conversion’s recorded revision](https://huggingface.co/freakyskittle/Zero-Cool-Mini-GGUF/tree/a5f875b5e375343f0fc08f24d9113162e8f9f7ef) and verify their SHA-256 against [provenance](PROVENANCE.md). The pinned repository could not be independently reached during kit preparation. If the pin is unavailable, the exact GPU experiment requires restored upstream access or copies with the verified hashes. Use the Q8_0 target only for the CPU profile.
3. Budget at least 18 GB for the two Atlas model files or 28 GB for the CPU model, plus room for the runtime. Atlas started with 35.5 GiB RAM available and had about 1 GiB of VRAM headroom at DSpark peak. Close competing GPU workloads on the machine you intend to use. The 256 GiB on FAT MAN describes the lab host. The Q8_0 weights alone are 25.9 GiB, and the runtime, context and OS need additional memory.

Keep the model files and runtime wherever you normally store them. Verify with `Get-FileHash -Algorithm SHA256 <file>` on Windows or `sha256sum <file>` on Linux.

## Start a profile

Run the examples from `Blackfrost/Zero-Cool`. Replace the example paths with your executable and model paths. In the GPU trial, standard and DSpark ran one at a time on the same port.

```powershell
python launch.py standard --server "C:/llama/llama-server.exe" --model "D:/models/Zero-Cool-Mini-Q4_K_M.gguf"
python launch.py dspark --server "C:/llama/llama-server.exe" --model "D:/models/Zero-Cool-Mini-Q4_K_M.gguf" --draft "D:/models/dspark-Zero-Cool-Mini-Q8_0.gguf"
```

```sh
python3 launch.py cpu --server ~/llama.cpp/build/bin/llama-server --model ~/models/Zero-Cool-Mini-Q8_0.gguf
```

The profile defaults use 4096 context and one request slot. Atlas also used `--no-op-offload`, which reduced the GPU compute buffer enough for the mixed placement on the 12 GB card. DSpark uses `--spec-type draft-dspark` with the build’s default draft length of 3. Use `--cpu-moe` to change expert placement on another GPU and record it with your results. Run `python launch.py --help` for port, context and thread overrides. Stop the foreground server with Ctrl+C.

Check `/health` for an HTTP 200 and `/v1/models` for the served model ID. By default Atlas is on `http://127.0.0.1:18471` with ID `zero-cool-mini-q4km`. The CPU recipe uses `http://127.0.0.1:18090` with ID `zero-cool-mini`.

## Use the model

From the public repository root, create a separate Frontier state directory for the experiment.

```sh
python run.py --state ./state/zero-cool init --endpoint http://127.0.0.1:18471/v1 --model zero-cool-mini-q4km --identity zero-cool --yes
python run.py --state ./state/zero-cool status
python run.py --state ./state/zero-cool chat "Name three ways to test interval merging." --identity zero-cool --timeout 900 --max-tokens 1024
```

For CPU, substitute port `18090` and model ID `zero-cool-mini`. Frontier sends ordinary chat requests. The runtime handles DSpark, and the direct API example in [coding clients and tools](CLIENTS.md) covers structured tool calls.

[Run the benchmark](BENCHMARKS.md) · [Configure Aider and test tools](CLIENTS.md) · [Check model and runtime provenance](PROVENANCE.md)
