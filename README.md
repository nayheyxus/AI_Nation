<p align="center">
  <img src="Art/ai-nation-crest.png" alt="AI NATION and REINS crest" width="170">
</p>

# AI NATION

**Your hardware. Your intelligences. Your nation.**

AI NATION is an open-source, offline-first ecosystem for creating, managing and connecting local AI intelligences — from a single computer to an entire distributed computing nation.

An intelligence is a named role with its own instructions. You keep its identity as you change the model or the hardware underneath it. This distribution gives you the console, the Control Center dashboard, the Aero interaction workspace and the optional applications, all pointed at **your own** model on **your own** machine. Once your runtime and model are installed, everything here runs with the internet disconnected.

[Install](docs/PUBLIC-EDITION.md) · [Applications and honest limits](docs/APPLICATIONS.md) · [The Blackfrost Collection](Blackfrost/README.md) · [Roadmap](ROADMAP.md)

## What you can run today

**Demonstrated in this release** — exercised in the first-run demonstration on one Windows 11 computer with one local OpenAI-compatible endpoint and a fresh state directory:

| | |
|---|---|
| **Frontier console** | Endpoint discovery, machine registration, editable identities, local transcripts, one bounded turn. Python standard library only. |
| **Nation setup and launcher** | `python nation.py setup` names your nation and finds your model; `launch`, `status` and `apps` start and report your applications. |
| **Control Center** | The operator dashboard: your machines, endpoint health, the live model, your identities, and "Ask the Lab" answered by your own model. |
| **Aero** | The intelligence workspace: sessions, streaming replies, artifacts, the Commons room and Agent Link status. |
| **Collective** | Off by default. A room on this computer and one bounded turn answered by your own model. |

**Included, not verified in this release** — the code ships and was used inside the original laboratory on its own configuration, but it was not exercised on a public install:

| | |
|---|---|
| **Aero Mobile** | An installable PWA and its loopback gateway for the same Aero sessions. Not reachable from a phone until you configure remote access yourself. |
| **Network Nation** | Offline LAN measurement of your own machines. |
| **Collective beyond one computer** | Rooms across several registered machines, collaboration runs, operator-gated tools and the separate multi-room frontend. |

The **Blackfrost Collection** is a standalone set of lab guides for running Zero-Cool-Mini locally, with its own documented record and limits.

**Known limitations.** Collective rooms are read in Collective itself, at its own console (`http://127.0.0.1:8899/`): Aero's Agent Link view and Aero Mobile do not read your Collective rooms in this edition, because the launcher configures no Agent Link service for them. In Control Center's Equipment Bay, a `LOCAL` Ask is one bounded single-prompt turn. The model sees no earlier turns, and the Bay keeps the latest completed answer in its thread only until you start a New conversation. Details are in [docs/APPLICATIONS.md](docs/APPLICATIONS.md#known-limitations).

What is **not** included — REINS engine lifecycle, the Superbrain fabric, Studio/GenLab, Faktranet, training and the Windows Companion — is listed with its specific blocker in [docs/APPLICATIONS.md](docs/APPLICATIONS.md). No name in that list is claimed as working.

## Install

Python 3.10+ and, for the graphical applications, Node.js 18+. One OpenAI-compatible endpoint you already run.

```bash
git clone https://github.com/nayheyxus/AI_Nation.git
cd AI_Nation
python -m pip install fastapi "uvicorn[standard]"
python nation.py setup
```

The wizard names your nation, names this computer, tests your endpoint, lists the models it actually serves and creates your first intelligence. Then:

```bash
python nation.py launch control-center    # http://127.0.0.1:8787
python nation.py launch aero              # http://127.0.0.1:8860
python nation.py chat "In one line, what are you?"
```

The [install guide](docs/PUBLIC-EDITION.md) covers state directories, custom ports, a second machine, identities and troubleshooting.

## Your nation, not ours

Nothing about the original laboratory is compiled in. There is no machine name, address, port, model id or identity that you are expected to inherit: `fleet.json` in your own state directory describes your whole installation, and the console and the graphical applications read the same file.

```bash
python nation.py status
python nation.py apps
python nation.py machine add --id workshop --name "Workshop PC" --endpoint http://192.0.2.10:8080/v1 --model your-model
python nation.py identity add --id atlas --name Atlas
```

A second machine is genuinely optional: it is probed when it is reachable and reported as unreachable when it is not. Startup never waits for it.

## Meet Our Nation

These portraits and identities are examples from the original AI NATION laboratory. They are not characters or machine names you are expected to inherit.

<p align="center">
  <img src="Art/vale.png" alt="Vale" width="120">
  <img src="Art/atlas.png" alt="Atlas" width="120">
  <img src="Art/forge.png" alt="Forge" width="120">
  <img src="Art/scout.png" alt="Scout" width="120">
  <img src="Art/wren.png" alt="Wren" width="120">
  <img src="Art/scholar.png" alt="Scholar" width="120">
</p>

| Intelligence | Role in the AI NATION lab |
| --- | --- |
| **Vale** | Coordination and general assistance |
| **Atlas** | Development and implementation |
| **Forge** | GPU compute |
| **Scout** | Workshop and lab operations |
| **Wren** | Creative experiments and independent critique |
| **Scholar** | Deep reasoning and CPU inference |

Create your own nation. Name your own machines, designate your own coordinator, and establish your own intelligences, each with its own identity, personality and responsibilities.

Our nation is just one possibility. What will yours become?

## The Blackfrost Collection

<a href="Blackfrost/README.md"><img src="Art/Coding.png" alt="AI NATION coding artwork for the Blackfrost Collection" width="360" align="right"></a>

A collection of experiments honoring Blackfrost’s contributions to independent AI. Start with **Project Zero Cool**, a local run of Blackfrost Research’s Zero-Cool-Mini using freakyskittle’s GGUF conversion. The lab includes the two Atlas GPU profiles, the FAT MAN CPU record, benchmarking, and connection guides for Frontier and Aider.

[Explore the collection](Blackfrost/README.md) · [Reproduce Project Zero Cool](Blackfrost/Zero-Cool/README.md)

<br clear="both">

## Platform

Verified on **Windows 11 with Python 3.12 and Node.js 24**. The Linux/macOS state path is implemented and documented but has not been verified for this release. Windows 10 was not exercised.

Every application started with `python nation.py launch` listens on loopback only, and none of them starts, stops or downloads a model. Network Nation's measurement listener binds only the addresses you give it.

## Credits

AI NATION was created and is operated by **Chris Nation**. The software in this repository is [MIT-licensed](LICENSE); the artwork has its own terms in [Art/README.md](Art/README.md), and third-party acknowledgements are recorded in [LICENSING.md](LICENSING.md).

<p align="center">
  <img src="Art/Connected-deer.png" alt="AI NATION connected fleet artwork for REINS" width="300">
  <img src="Art/research.png" alt="AI NATION research artwork" width="300">
</p>
