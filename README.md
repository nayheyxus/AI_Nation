<p align="center">
  <img src="Art/ai-nation-crest.png" alt="AI NATION and REINS crest" width="170">
</p>

# AI NATION

**Your hardware. Your intelligences. Your nation.**

AI NATION is an open-source, offline-first ecosystem for creating, managing and connecting local AI intelligences — from a single computer to an entire distributed computing nation.

An intelligence is a named role with its own instructions. You can keep its identity as you change the model or hardware underneath it. Frontier, the public edition, gives you the first working piece of that ecosystem. Give an intelligence a name, point it at a model you run, and start a conversation from your terminal. Once your local runtime and model are installed, Frontier can run with the internet disconnected.

[Install Frontier](docs/FRONTIER.md) · [The Blackfrost Collection](Blackfrost/README.md) · [Public roadmap](ROADMAP.md)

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

## What you can use today

| Area | Availability |
| --- | --- |
| **Frontier Foundation Alpha** | Public console for endpoint discovery, machine registration, editable identities, local transcripts, and one bounded turn against an OpenAI-compatible model. |
| **The Blackfrost Collection** | Standalone lab guides and scripts. Bring your own compatible runtime and model files. |
| **REINS and Control Center** | Private lab applications for per-node model lifecycle and fleet operations. |
| **Collective, Aero, Studio and GenLab** | Private lab applications for collaboration, desktop/mobile access, and creative work. |
| **Superbrain, UltraBrain and Plato** | Experimental research into cooperative reasoning, distributed inference, and cross-model activation transfer. |

<p align="center">
  <img src="Art/Connected-deer.png" alt="AI NATION connected fleet artwork for REINS" width="300">
  <img src="Art/research.png" alt="AI NATION research artwork" width="300">
</p>

## Start with Frontier

Install Python 3.10 or newer and start an OpenAI-compatible local inference server. Frontier itself uses the Python standard library.

```sh
git clone https://github.com/nayheyxus/AI_Nation.git
cd AI_Nation
python run.py init
python run.py status
python run.py chat "In one line, what are you?"
```

The [Frontier guide](docs/FRONTIER.md) covers setup, identity files, additional machines, state paths, and commands. The [roadmap](ROADMAP.md) covers what comes next.

AI NATION was created and is operated by **Chris Nation**. Frontier software is [MIT-licensed](LICENSE). See [artwork credits and terms](Art/README.md) and [licensing details](LICENSING.md).
