# Model and runtime provenance

[Thinking Machines Lab’s Inkling-2-Mini](https://huggingface.co/thinkingmachines/Inkling-2-Mini) is the foundation. [Blackfrost Research’s Zero-Cool-Mini](https://huggingface.co/Blackfrost-Research/Zero-Cool-Mini/tree/0cf85ede3361856865c7cdde3da89a01adb52970) (revision `0cf85ede3361856865c7cdde3da89a01adb52970`) builds on the Derisked branch and keeps the stock Inkling chat template and upstream MTP module. The local experiment used [freakyskittle’s GGUF conversion](https://huggingface.co/freakyskittle/Zero-Cool-Mini-GGUF/tree/a5f875b5e375343f0fc08f24d9113162e8f9f7ef) at `a5f875b5e375343f0fc08f24d9113162e8f9f7ef`. Model weights and compiled runtimes are obtained separately under their respective upstream terms.

| GGUF | Bytes | SHA-256 |
| --- | ---: | --- |
| `Zero-Cool-Mini-Q4_K_M.gguf` | 17,478,093,984 | `2d3a34365297eb1c8766ca9483a914a6e30ae957607f46a4298bc67c9a712a35` |
| `dspark-Zero-Cool-Mini-Q8_0.gguf` | 404,128,352 | `0d65011924b7af73a170976db36769709d12f67a5ebae8c85ce41f9feecb3c82` |
| `Zero-Cool-Mini-Q8_0.gguf` | 27,820,099,104 | `ebe489aa6345388786ce67c6732f8fd0b6a64037425c62f075a48814fbf3253d` |

The first two digests were confirmed on Atlas. The Q8_0 digest is from the conversion’s archived file listing. FAT MAN’s endpoint and process agree on the filename and Q8_0 quantization; the checksum of the deployed file remains unconfirmed.

## Runtime identification

Atlas ran llama.cpp build `b12823`, revision `3ab385146`, with CUDA 13 support for SM 8.6. The recorded `llama-server.exe` SHA-256 is `55daa65305c1f8b363b9ddb982110c9fa077483d745803489fd9dbd8f8dabf5`. Check `llama-server --version` before recording results. A build from the same tag can have different executable bytes.

To build the same source independently, install a C++ compiler, Git and CMake. For CUDA builds also install the CUDA toolkit and a compatible compiler. On Windows run these commands from a Visual Studio developer shell with the corresponding toolset installed.

```sh
git clone --branch b12823 --depth 1 https://github.com/ggml-org/llama.cpp.git
cd llama.cpp
cmake -S . -B build -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=86
cmake --build build --config Release --target llama-server
```

Use the architecture of your GPU if it differs from Atlas. For a CPU build on Linux, run `cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DGGML_CUDA=OFF` in a fresh checkout, then build the same target. The FAT MAN probe saw a local source-built executable. Its commit and executable hash are still needed to reproduce that binary exactly.

The GGUF card and native model card use different license metadata. Follow both upstream release terms when obtaining the files. This kit grants no redistribution permission for those artifacts.
