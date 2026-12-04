"""Run one Zero Cool llama-server profile in the foreground."""
import argparse
from pathlib import Path
import subprocess


def command(args):
    cpu = args.profile == "cpu"
    context = str(args.context)
    port = args.port or (18090 if cpu else 18471)
    threads = args.threads or (10 if cpu else 8)
    alias = "zero-cool-mini" if cpu else "zero-cool-mini-q4km"
    cmd = [
        str(args.server), "-m", str(args.model), "--alias", alias,
        "--host", "127.0.0.1", "--port", str(port), "-c", context,
        "-np", "1", "-t", str(threads), "--jinja",
    ]
    if cpu:
        cmd += ["--offline", "--gpu-layers", "0", "--temp", "0",
                "--reasoning-format", "deepseek"]
    else:
        experts = args.cpu_moe if args.cpu_moe is not None else (
            12 if args.profile == "dspark" else 11
        )
        cmd += ["--no-webui", "-ngl", "99", "--n-cpu-moe", str(experts),
                "--no-op-offload", "-fa", "on", "--no-mmproj", "--metrics", "-lv", "4"]
        if args.profile == "dspark":
            cmd += ["-md", str(args.draft), "--spec-type", "draft-dspark", "-ngld", "99"]
    return cmd


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", choices=("standard", "dspark", "cpu"))
    parser.add_argument("--server", type=Path, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--draft", type=Path)
    parser.add_argument("--port", type=int)
    parser.add_argument("--context", type=int, default=4096)
    parser.add_argument("--threads", type=int)
    parser.add_argument("--cpu-moe", type=int)
    args = parser.parse_args()
    if (args.profile == "dspark") != (args.draft is not None):
        parser.error("--draft is required for the dspark profile only")
    if args.profile == "cpu" and args.cpu_moe is not None:
        parser.error("--cpu-moe applies only to GPU profiles")
    if args.port is not None and not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    if args.context < 1 or (args.threads is not None and args.threads < 1):
        parser.error("--context and --threads must be positive")
    if args.cpu_moe is not None and args.cpu_moe < 0:
        parser.error("--cpu-moe must be nonnegative")
    for name in ("server", "model", "draft"):
        path = getattr(args, name)
        if path is None:
            continue
        path = path.resolve()
        if not path.is_file():
            parser.error(f"--{name} does not point to a file: {path}")
        setattr(args, name, path)
    try:
        return subprocess.run(command(args), cwd=args.server.parent).returncode
    except KeyboardInterrupt:
        return 130
    except OSError as exc:
        parser.exit(1, f"Cannot start llama-server: {exc}\n")


if __name__ == "__main__":
    raise SystemExit(main())
