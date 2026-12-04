# Historical benchmarks and replay

These are AI NATION’s local GGUF results. Blackfrost Research’s upstream benchmarks used a separate native serving stack.

## Atlas · Windows, RTX 3080 Ti 12 GB

Project Zero R1 First Light, December 3, 2026. One coding run per profile, context 4096, 8 threads, one request slot, temperature 0 and low reasoning effort. First token includes reasoning or answer text.

| Coding task measurement | Standard · 11 CPU expert layers | DSpark · 12 CPU expert layers |
| --- | ---: | ---: |
| Readiness, health HTTP 200 | ~6 s | ~6.4 s |
| First token | 2.07 s | 3.79 s |
| Generation | 810 tokens at 22.4 tok/s | 834 tokens at 23.6 tok/s |
| Full request | 38.0 s | 39.0 s |
| Draft acceptance | — | 567 / 798 (71.1%) |
| Peak total VRAM used | 10,792 MiB | 11,096 MiB |
| Peak server working set | 16.9 GiB | 17.2 GiB |
| Generated tests | 6 / 6 passed | 6 / 6 passed |

Both code outputs also passed fixed-case, input mutation and comparison against a reference on 500 random cases in the historical harness. The standard request had 12 cached prompt tokens. DSpark decoded faster in this sample and took longer overall. Expert placement and caching differed, so this is a historical observation from two individual requests.

## FAT MAN · Linux, CPU-only Q8_0

Project Zero R3 server timings from December 3, 2026. Three early completed requests reported **3.80, 3.94 and 3.86 tok/s** (34, 66 and 80 decode tokens respectively). A later request completed 377 decode tokens at **3.30 tok/s**. These logs are separate from the Atlas coding benchmark. The retained CPU record does not establish a historical TTFT or peak RAM value.

## Measure your run

1. Start one profile and time process start to the first HTTP 200 from `/health`. Record the runtime version, model hashes, context, threads and expert placement. Record whether the run started with a warm process or a cold launch.
2. Run the original coding prompt and save its response. Stop the server and repeat for the other profile, using a different output filename. For a shorter smoke prompt, use `text` in place of `code`.

   ```sh
   python benchmark.py code --output standard-response.txt
   python benchmark.py code --output dspark-response.txt
   python benchmark.py code --endpoint http://127.0.0.1:18090/v1 --model zero-cool-mini --output cpu-response.txt
   ```

3. Record first-token and wall times from the client. Use its optional server `timings` field or the server’s final timing line for decode rate. For DSpark, count accepted / drafted tokens from the server timing or speculative summary, keeping both counts. Measure peak VRAM with `nvidia-smi` and process memory with your OS monitor while the request runs. Use several repetitions if comparing profiles.
4. Inspect the generated Python module before running it. Copy the Python inside its fenced block into an empty test workspace as `test_merge_intervals.py` and run `python -m pytest test_merge_intervals.py`. Check that empty, nested, touching, unsorted and disjoint intervals work and that the caller’s input list is unchanged.
