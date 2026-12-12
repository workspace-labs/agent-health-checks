# Health checks for AI agents

![agent-health-checks: know what is fragile before an agent changes it. A stethoscope rests on a project folder, beside three signs with the results a project can get: Healthy, Watch and Needs attention.](media/agent-health-checks-hero.jpg)

**An agent is only as good as the instructions it loads and the code it opens. Almost nobody checks either.**

![Terminal output from version 0.17.0 on 9 December 2026. Skills Checker examined the sample field-notes and trail-map skills. Project Checker rated the sample tide-times project Watch for a missing README.](media/health-checks.png)

This is a working pattern for auditing both — with two read-only checkers that produce evidence a person can act on, and no authority to change anything they find.

It is tool-agnostic. Nothing here depends on a particular model, CLI, or framework.

Both checkers live in [`skills/`](skills).

Version **0.18.0**

---

## The problem, twice

### The toolbox rots, and it doesn't look like rot

Agents choose a tool by reading its description. So the moment two tools describe overlapping jobs, the choice between them stops being predictable — and that failure doesn't present as a duplicate. It presents as a *random bug*: the same request works on Monday and does something strange on Thursday, and you go looking in the wrong place.

It happens easily. Skills arrive from different sources, get installed months apart, and nobody re-reads the descriptions as a set. On 26 November 2026, Skills Checker found **84 unique skills and 18 duplicate-name findings** in one working toolbox. [Testing record](TESTING.md)

The same blind spot hides slower problems. A tool can ship bundled code that runs shell commands, reach the network, point at a reference file that isn't there, or link out of its own folder through a symlink. None of that is visible from the one line an agent reads before loading it.

### The person approving can't see the state of the code

Before you let an agent change a project, the useful question is *what's already fragile here* — broken local references, untested paths, patterns that swallow errors, files nobody imports any more.

Asking the agent that is about to do the work is not an answer. That's an opinion produced by the thing being judged. And if the person holding the decision doesn't read code — very often they don't, and shouldn't have to — they have no way to form their own.

---

## What each checker reads

| Checker | Reads | Reports |
|---|---|---|
| **Skills Checker** | The instructions agents load | Structure, trigger wording, safety signals, portability, cross-model compatibility |
| **Project Checker** | JavaScript and TypeScript projects | Structure, broken local references, risky patterns, testing gaps, performance signals, maintainability |

Skills Checker compares the decoded skill name with its folder, treats null optional fields as omitted, checks the shape of supplied values and counts description length in Unicode code points.

It checks images inside links, follows the inner link when inline links are nested, and resolves wrapped reference definitions. It skips references in Markdown and YAML comments and folders containing only desktop metadata. English trigger wording can produce an informational note. The script checks recognize forced Git cleanup, APFS volume erasure and deletion, global JavaScript fetch calls using direct or optional access, and calls bound to Python requests imports. Git dry runs and formatter help stay quiet.

Every project report counts the JavaScript and TypeScript files its code rules examined and names other recognized languages it saw. A Python-only or Go-only project gets a coverage finding and a **Watch** status. A mixed project can also get a coverage finding when enough of its source uses other languages.

**Two, not one.** Instructions and source code are different material with different risks, and one report that mixes them serves neither. Separate checkers get precise triggers, tighter boundaries, and a report you can read in one sitting.

---

## Run them

Both checkers live in [`skills/`](skills). They are plain Node scripts — no dependencies, no install step, no network access. Use a trusted clone outside the project you check.

The Project Checker script does not check where its own file is. Only the agent enforces the rule that the scanner must be outside the project.

```bash
git clone https://github.com/workspace-labs/agent-health-checks.git
cd agent-health-checks

# check the instructions your agents load
node skills/audit-agent-skills/scripts/audit-skills.js

# check the code before an agent changes it
node skills/audit-project-health/scripts/audit-project.js --path /absolute/project/path
```

Add `--json` for a machine-readable report. Run either script with `--version` alone to print its release. The [report format](REPORT-FORMAT.md) lists the fields and exit codes for each checker.

Skills Checker’s default JSON includes byte counts for the instruction body and frontmatter. Use `--json --include-body` to include their full values. On a default run, **Not checked** lists other skill locations and counts their `SKILL.md` files. A partial count is a lower bound. Only requested roots receive verdicts. To audit a listed location, pass its path with `--root`.

**Before installing a skill**, set `CANDIDATE` to the new skill’s folder and `COLLECTION` to an installed skills folder. Compare them together from the trusted clone.

```bash
node skills/audit-agent-skills/scripts/audit-skills.js --root "candidate=$CANDIDATE" --root "collection=$COLLECTION" --json
```

The `--root` options replace all default roots. Add another labelled `--root` for each additional installed folder. A `duplicate-name` finding identifies a name clash. **Closest descriptions** (`summary.closestPairs` in JSON) ranks possible job clashes for a person to judge.

Project Checker accepts `--path`, `--id`, `--name`, `--profile workspace` and four positive whole-number limits: `--max-files`, `--max-file-bytes`, `--max-total-bytes` and `--max-duration-ms`. Value options accept both a space and an equals sign. Choose a project folder. The checker refuses filesystem roots, the home folder and every ancestor of home. Folders inside home are accepted. The optional workspace profile applies exclusions for the owner's app layout and is unrelated to package-manager workspaces. Use it only when the person asks for it by name. The `package.json` key `projectDoctor` keeps its original spelling for compatibility with existing apps.

## Reading the answer

| Exit | Skills Checker | Project Checker |
|---|---|---|
| 0 | Scan finished with no Broken skill or open safety finding listed under exit 2. Review findings can still be present. | Healthy or Watch. |
| 1 | Invalid usage, an unavailable explicit root, zero skills across all explicit roots, or a checker failure. | Invalid usage or an Unavailable report. |
| 2 | A Broken skill or an open `destructive-command`, `code-execution`, `network-access`, `download-and-run`, `hidden-characters`, `credential-access`, `decode-and-run`, `safeguard-off`, `load-time-command`, `frontmatter-hooks` or `unrestricted-shell-grant` finding. | Needs attention. |

Both commands refuse unknown options. Run either with `--help` or `--version` alone for exit 0.

- **Skills Checker** gives each finding a rule code, check area, severity, file, line, message and suggestion. The terminal groups repeats and JSON includes every finding.
- **Project Checker** gives each finding an ID, rule code, category, severity, confidence, file, line, message, impact, a verification step and a recommendation. Read the scan boundaries to see what was skipped.

## Install

Node.js 20 is the minimum and has reached [end of life](https://nodejs.org/en/about/eol). CI runs Node 20, 22, 24 and 26 on macOS, Ubuntu Linux and Windows. [Testing record](TESTING.md)

To install both skills for your agent, run the command below and choose the agent when prompted. The skills CLI discovers this repository’s two `skills/<name>/SKILL.md` packages. [Vercel CLI reference](https://github.com/vercel-labs/skills/blob/main/docs/commands.md) · [Skill discovery](https://github.com/vercel-labs/skills/blob/main/docs/creating-skills.md#skill-discovery)

```bash
npx skills add workspace-labs/agent-health-checks -g --skill audit-agent-skills audit-project-health
```

To copy both by hand, first clone the repository as shown in **Run them** and start in its root. Choose the personal skills directory for your agent. The commands stop if either destination name already exists.

**macOS or Linux**

```sh
(
  set -e
  skills_dir="$HOME/.claude/skills"   # For Codex use "$HOME/.agents/skills"
  mkdir -p "$skills_dir"
  for name in audit-agent-skills audit-project-health; do
    if [ -e "$skills_dir/$name" ] || [ -L "$skills_dir/$name" ]; then
      echo "Already exists: $skills_dir/$name" >&2
      exit 1
    fi
  done
  for name in audit-agent-skills audit-project-health; do
    mkdir "$skills_dir/$name"
    cp -R "skills/$name/." "$skills_dir/$name/"
  done
)
```

**Windows PowerShell**

```powershell
$skillsDir = Join-Path $env:USERPROFILE '.claude\skills'  # For Codex use '.agents\skills'
$names = 'audit-agent-skills', 'audit-project-health'
New-Item -ItemType Directory -Path $skillsDir -Force -ErrorAction Stop | Out-Null
$existing = Get-ChildItem -LiteralPath $skillsDir -Force -ErrorAction Stop
foreach ($name in $names) {
    if ($existing.Name -contains $name) { throw "Already exists: $skillsDir\$name" }
}
foreach ($name in $names) {
    $dest = Join-Path $skillsDir $name
    New-Item -ItemType Directory -Path $dest -ErrorAction Stop | Out-Null
    Get-ChildItem -LiteralPath "skills/$name" -Force -ErrorAction Stop |
        Copy-Item -Destination $dest -Recurse -ErrorAction Stop
}
```

---

## What makes a checker worth trusting

**It never runs what it inspects.** Static evidence only — no executing bundled scripts, no network, no installs. You are inspecting something you don't yet trust; running it first is the wrong order.

**Project Checker labels its certainty.** *Confirmed* means the static evidence demonstrates the issue. *Likely* calls for a runtime check. A *recommendation* identifies an improvement. Skills Checker uses the severity labels *error*, *review* and *info*. An *info* finding appears as *NOTE* in the terminal and leaves the verdict and exit code unchanged.

**It fails closed and stays honest about its edges.** A link escaping its own folder is refused and reported, not followed. Scans are bounded — and whatever got skipped for size stays visible in the report rather than quietly counting as clean.

**It says what it cannot prove.** A clean static report is not proof of runtime safety. Saying so is what keeps the clean reports meaningful.

---

## Diagnosis is not treatment

This is the load-bearing rule: **the checker has no power to fix anything.** This repository contains the two read-only checkers. Their work ends with a report.

In the author's own workflow outside this repository, a fresh scan supplies the evidence for a repair task. A person approves the task before the repair starts. The author then backs up the affected files, checks the change, and scans again to compare the results.

Two reasons it's built that way. A scanner that can also repair will eventually repair something it misdiagnosed, confidently and at scale. And the evidence a person approves has to be the evidence *as of the approval* — not a screenshot of last week's scan, which is how you end up authorising a fix for a problem that has already moved.

---

## Why this got built

Neither checker was designed in the abstract. Both are scar tissue.

**Skills Checker** came from losing whole working sessions to a problem that never announced itself. Two tools quietly competed for the same job; the symptom was inconsistency, not duplication, so the search always started somewhere else. It happened more than once — including with a well-known skill, hundreds of thousands of installs deep, that turned out to do the same job as a tool already installed. The rule that came out of it (*search before you build a new tool*) was the obvious half. The audit is the half with teeth, because a rule is a request and a check is a result.

**Project Checker** came from one sentence: *"I'm not a developer — even if I read the code I won't understand it."* That's the honest position of most people approving AI work now, and it makes "do you approve this?" an unanswerable question. So the code got a checker that answers in plain language, with a location attached, before anything is changed.

The general lesson underneath both: **when the same shape of mistake keeps coming back, don't write a smarter rule — build the check.** Rules depend on someone remembering them at the exact moment they're inconvenient. Checks don't.

---

## What it costs

An honest accounting:

- **Audits produce noise.** A skill can earn *Needs review* for a deliberate choice. Somebody still has to read them, and a report nobody reads is worse than no report, because it looks like coverage.
- **Static analysis has a ceiling.** It sees structure and shape, not behaviour. It will never catch everything, and pretending otherwise is how a clean report becomes a false comfort.
- **It's another thing to maintain.** The checkers are software too, with their own bugs and their own blind spots.

**Worth it when:** more than one agent shares a toolbox, tools arrive from outside, or the person approving the work can't personally verify it.

**Not worth it when:** one agent, a couple of hand-written tools, nothing anyone else depends on. Read them yourself and move on.

---

## The shortest version

> Check the instructions before an agent loads them, and the code before an agent changes it. Keep the check read-only, evidence-backed, and honest about its own certainty — then make every fix pass through a person.

---

## Works best with

- Use Project Checker when documenting how an existing project works. The owner can sort the findings before agreeing to changes, dates and budget. [project-docs](https://github.com/workspace-labs/project-docs)
- Follow the wider sequence from discovery through handover and maintenance. [project-journey](https://github.com/workspace-labs/project-journey)

## Working on this repository

Run `node --test` from the clone. The contributor guide explains how to test a new rule and how a named release reaches a downstream app. [AGENTS.md](AGENTS.md)

<sub>by Workspace Labs · Drawn from a working system, not a thought experiment.</sub>
