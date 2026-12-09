# JSON report formats

Pass `--json` to either checker. Both reports use `schemaVersion: 1` and identify the release in `checkerVersion`. A skills report groups findings by installed skill in `skills`. A project report has a top-level `findings` array.

## Skills Checker report

| Top-level key | Meaning |
|---|---|
| `schemaVersion`, `checkerVersion` | Numeric schema version (`1`) and the checker release string. |
| `generatedAt` | UTC timestamp for this run in ISO 8601 format. |
| `readOnly`, `disclaimer` | The boolean `true` and the description of the scan's limits. |
| `roots` | Each requested root has `id`, `label`, `path`, `exists`, `state` and a `skills` count. The four state strings are `read`, `missing`, `not a folder` and `unreadable`. An existing root that cannot be listed retains `unreadable: true`. The optional `containers` array contains `{ name, skills }` for each top-level container, recording its folder name and number of discovered skills. Optional `notSearched` lists skipped hidden folders as paths relative to that root. |
| `coverage` | Optional on a default scan. Each `{ path, kind, count, partial }` describes one location outside the judged roots or a skipped hidden folder. Kinds are `hidden`, `plugin`, `project` and `other-agent`. The count covers files named `SKILL.md`. A true `partial` means the count is a lower bound. The complete coverage walk shares one 1,600 ms deadline. |
| `summary` | Counts of unique `skills`, identical `mirrors`, `findings`, and one count per key in `statuses`. |
| `skills` | Array of unique skills. Copies with the same name and digest share an entry, retain findings from each installation and take the worst status. Multiple physical copies with the same name within one root raise a duplicate-name finding. A recognized linked installation adds a source to the target card. |

Each skill contains `id`, `name`, `folder`, `description`, `digest`, `fileCount`, `totalBytes`, `sources`, `findings`, `axes`, `status`, `statusKey` and `counts` (`errors`, `review` and `info`).

**Command-line and module contract.** Since 0.9.0, `--json` replaces `body` and `frontmatter` with `bodyBytes` (UTF-8 length of the trimmed text) and `frontmatterBytes` (UTF-8 length of the compact JSON serialization of the parsed fields). The digest is available in both formats. Use `--json --include-body` for the complete skill objects. The synchronous module call `auditSkillRoots(options)` always includes the trimmed `body` and parsed `frontmatter`. The Workspace Skills page reads the body to draw links between skills.

**Description comparisons.** `summary.closestPairs` holds up to five entries shaped as `{ names: [first, second], score }` for distinct names with at least one shared job word. The score divides the number of shared job words by the size of the smaller set of distinct job words. Each pair of names appears once at its highest observed score. Ties sort by the two names. When no pair qualifies, JSON contains an empty array and the terminal prints `Closest descriptions: none`. This ranking has no effect on findings or statuses.

The optional `summary.descriptionCharacters` has numeric `claude` and `codex` totals when the scan includes a personal root for either agent. Each observed installation contributes the Unicode code points in its declared name and description to its agent's total. The terminal gives the documented default listing budgets as estimates. See the [compatibility notes](skills/audit-agent-skills/references/compatibility.md).

**Layout advice.** The `deep-reference` message is `Reference is reachable only through another reference: <file>`. A direct link or an existing Markdown file named in the guide's prose or backticks takes precedence over any indirect path. Long-reference contents advice applies to Markdown documents over 100 lines.

| Status key | Printed label |
|---|---|
| `universal` | Universal |
| `claude` | Claude-ready |
| `codex` | Codex-ready |
| `workspace` | Workspace-specific |
| `review` | Needs review |
| `broken` | Broken |

`axes` grades `structure`, `triggers`, `safety`, `portability`, `claude` and `codex`. Each grade is `pass`, `review` or `fail`. A finding has seven keys.

| Finding key | Meaning |
|---|---|
| `file`, `line` | **Identity.** Evidence path and one-based line. A missing instruction file can still be identified as `SKILL.md`, line 1. |
| `code`, `message`, `axis` | **Identity.** Rule code, exact message text, and one of the six axes. |
| `severity` | `error`, `review` or `info`. An `info` finding prints as NOTE, counts toward `counts.info` and total findings, and leaves every axis, verdict and exit code unchanged. |
| `suggestion` | Suggested next action. |

Finding identity also includes the enclosing skill's **digest and list of install locations**. Each entry in `sources` contains the root's `id`, `label` and displayed `root`, the installed folder's `path` and the `skillMd` path. A linked install adds `isLink: true` to its source. Ordinary sources have the original five fields. Home-relative paths display with a leading `~`. The list preserves root traversal order. When a top-level install link identifies a skill deeper than normal discovery under overlapping roots, the most specific eligible root owns its target. Skills findings do not carry a separate finding ID or confidence level.

The skill's `id` joins its name and digest with a colon. The digest is 64 lowercase hexadecimal characters. For an ordinary skill, sort scanned files by relative path in UTF-16 code-unit order. Omit `.DS_Store`, `Thumbs.db` and `desktop.ini`. Hash UTF-8 text with CRLF normalized to LF. Hash binary or non-UTF-8 files with their original bytes. Both use SHA-256. Use the marker `oversized:<size>` for an oversized file. Feed each relative path, a NUL byte, the hash or marker, and a final NUL byte into the outer SHA-256. A matching digest describes the scanned content. The unread findings give the extent of excluded content. For a refused root symlink, the hash input consists of the following NUL-separated values in order. It starts with the literal `skill-symlink-refusal`, rule code, entry name, displayed root, displayed link path, and either the resolution error code or the displayed resolved path.

The terminal report starts with root states. A missing default root is quiet in the terminal. The JSON report includes the state of each requested root. A completed scan exits **0** with no Broken skill or open safety finding listed under exit 2. It exits **2** for any Broken skill or open `destructive-command`, `code-execution`, `network-access`, `download-and-run`, `hidden-characters`, `credential-access`, `decode-and-run`, `safeguard-off`, `load-time-command`, `frontmatter-hooks` or `unrestricted-shell-grant` finding. Exit **1** takes precedence for an unavailable explicit root, zero skills across all explicit roots, a usage error or a caught failure. Help and version requests exit **0**.

The CommonJS module exports the functions `auditSkillRoots`, `parseFrontmatter` and `overlapScore`, plus `AXES` and `DEFAULT_LIMITS`. The functions return their results synchronously.

### Skill findings added in 0.6.0

All three codes use the structure axis and review severity. Angle brackets mark variable values.

| Code | Exact message |
|---|---|
| `unread-directory` | `Skipped <relative directory> (unread files: <n>)` |
| `unread-files` | `Files not read because of scan limits: <n>` |
| `unverified-reference` | `Could not verify reference: <reference>` |

A missing file can produce `broken-reference` only when `SKILL.md` or `agents/openai.yaml` claims a bundled file through an internal Markdown link outside code or a path under `scripts/`, `references/` or `assets/`. Those folder paths can start with `./` or `${CLAUDE_SKILL_DIR}/`. Since 0.13.1, a bare spelling such as `scripts/deploy` in frontmatter, Markdown prose or a longer YAML text value can be ordinary slash-separated wording. Markdown prose includes list items and their paragraphs. When every part after the folder contains only lowercase letters, letters without case or combining marks, a missing target gets `unverified-reference` with review severity after an instruction verb. In `SKILL.md`, the instruction can wrap within the same paragraph or frontmatter value. Ordinary wording without that cue gets no missing-file finding, so a real extensionless path with that spelling needs markup, a path prefix or an instruction to be reported. Marked paths and paths used as an entire YAML value keep their existing missing-file checks. Unresolved paths in other Markdown files, uncertain inputs and links leaving the skill produce `unverified-reference` with review severity.

The existing `symlink-root-escape` finding now uses the structure axis and the message `Refused skill symlink escaping <root>. Target <target> was not checked.` Its severity is review. Refused install links are excluded from duplicate-name checks.

### Skill findings and terminal presentation in 0.7.0

The terminal groups findings by code and prints the location and message of the first example, the number of occurrences when repeated, and the suggested next step. Safety groups appear first and are always visible. Up to eight groups are shown unless more are needed for safety. The omission count counts individual findings in hidden groups. JSON retains every original finding.

Both terminal reports display embedded control characters, line separators and directional formatting marks as visible Unicode escapes. The JSON reports preserve their original strings.

| Code | Axis and severity | Exact message |
|---|---|---|
| `invalid-yaml` | structure error in skill frontmatter | `frontmatter is not valid YAML` |
| `unverified-yaml` | structure review in skill frontmatter | `frontmatter could not be verified` |
| `invalid-yaml` | codex error | `agents/openai.yaml is not valid YAML` |
| `unverified-yaml` | codex review | `agents/openai.yaml could not be verified` |
| `extra-frontmatter-fields` | portability review | `Fields outside the Agent Skills specification: <field> (<product>)` |
| `compatibility-too-long` | structure error | `Compatibility exceeds the 500-character limit` |
| `claude-description-angle-bracket` | Claude review | `Claude uploads reject angle brackets in the description. Claude Code accepts them and displays &lt; and &gt;.` |
| `claude-name-angle-bracket` | Claude review | `Claude uploads reject angle brackets in the name. Claude Code rejects this frontmatter name. The skill can still load under a valid folder name.` |

For multiple extra fields, the message lists each field and product separated by a comma and a space. The product labels are `Claude Code` and `product unconfirmed`. The existing `allowed-tools-extension` message now reads `The Agent Skills specification marks allowed-tools as experimental`.

## Project Checker report

| Top-level keys | Value |
|---|---|
| `schemaVersion`, `checkerVersion`, `readOnly` | Schema number `1`, checker release string, `true`. |
| `projectId`, `projectName`, `root` | Identifier, display name and absolute path. Accessible roots use their real path. |
| `digest` | 64 lowercase hexadecimal characters, produced by SHA-256. |
| `status`, `statusKey`, `stack` | Display label, machine key and array of detected stack labels. An unavailable root reports `["Unknown"]`. |
| `summary` | Integer counts named `findings`, `confirmed`, `likely`, `recommendation` and `high`. The last counts both high and critical findings. |
| `findings`, `notices` | Arrays. Each notice carries `code` and `message` and may include `actionable`, `classification` and `count`. Repeated single-path notices of one code share a count and at most ten example paths. |
| `limits` | Numeric bounds named `maxFiles`, `maxFileBytes`, `maxTotalBytes` and `maxDurationMs`. |
| `scan` | Contains `complete`, `stoppedBy` and `unjudgedSources`. `complete` is false if a bound stopped the audit or the project was unavailable. `stoppedBy` lists each reached scan bound in this order: `files`, `bytes`, `time`, `wall`. `unjudgedSources` lists every discovered eligible runtime source path whose read or code checks did not finish, sorted by path. These fields do not affect the digest or finding IDs. |
| `fileCount`, `totalBytes`, `durationMs`, `disclaimer` | Collected file count, bytes counted by the scan, elapsed wall time for the whole audit in milliseconds (including rules and report preparation) and a static-analysis disclaimer. |

Status keys and labels are `healthy` (Healthy), `watch` (Watch), `attention` (Needs attention) and `unavailable` (Unavailable). A confirmed or high/critical finding produces Needs attention. Other findings produce Watch. An accessible project with zero findings reports Healthy.

Each finding has `code`, `category`, `severity`, `confidence`, `message`, `file`, `line`, `impact`, `verify`, `recommendation` and `id`. Severity ranks are `critical`, `high`, `medium` and `low`. The current rules emit the latter three. Confidence values are `confirmed`, `likely` and `recommendation`. The file is a project-relative path with forward slashes, or `.` for project-level evidence. Lines begin at 1. A counted finding can point only to its first example.

**Identity.** Resolve a project finding using the report's `digest` together with its finding `id`. The ID is the first 24 lowercase hex characters of SHA-256 over the UTF-8 JSON object containing `reportDigest` followed by the ten finding fields listed above in order, ending with `recommendation`. This makes the rule code, exact message, location and all other finding text significant. Project findings have no axis or list of install locations.

The report digest hashes the collected relative paths paired with their file digests, sorted in UTF-16 code-unit order on the paths. A NUL separates each path and digest and each pair. Read file bytes contribute a SHA-256 hex digest. Binary files, protected names and oversized files contribute size markers such as `binary:3`, `secret:4` and `oversized:5`. An empty collection hashes `empty:<real root>`. An unavailable root hashes `unavailable:<requested absolute path>:<error message>`. An unavailable digest depends on the path and error text. Desktop metadata files (`.DS_Store`, `Thumbs.db`, and `desktop.ini`) contribute neither paths nor bytes.

**CLI.** Use `node scripts/audit-project.js --path <folder>` with optional `--json`, `--id <id>`, `--name <name>`, `--profile workspace`, `--max-files <n>`, `--max-file-bytes <n>`, `--max-total-bytes <n>` and `--max-duration-ms <n>`. All value options accept either a space or an equals sign. Limits are positive decimal whole numbers. Defaults are 2,400 files including links, 524,288 bytes per file, 14 MiB of text in total and 1,600 ms of checker CPU time (user plus system). Directory listing uses at most half the CPU budget. Once a runtime source has been read, the collector stops additional reads at three quarters of the configured CPU budget to leave time for judgment. Reaching either phase limit marks the scan incomplete even if judgment finishes below the full CPU limit. If listing stops early, the checker can continue with the files found so far. The wall-clock ceiling is ten times the CPU limit, 16,000 ms by default, and is checked between disk operations. A disk operation already in progress can run past the ceiling. Files detected as binary by extension or by sniffing do not consume the text budget.

Healthy and Watch exit 0. Needs attention exits 2. An inaccessible or refused folder prints an Unavailable report and exits 1. A scan stopped by a bound prints an Incomplete line under the status and names each stopping bound with its numeric limit. Every proved finding remains in the report. Findings that give Needs attention keep that status and exit 2, even when no runtime source finished both passes.

A CPU or wall stop gives Unavailable and exit 1 when a project has eligible runtime source, none of it finished both rule passes, and the verdict would otherwise be Watch or Healthy. If no eligible runtime source was found, a CPU or wall stop still gives Unavailable and exit 1 when it cut the directory listing short or prevented any file from being judged, provided the verdict would otherwise be Watch or Healthy.

Unknown options, missing values, invalid profiles and invalid limits produce a diagnostic and usage on stderr and exit 1. Repeating a value option exits 1 and prints a single diagnostic naming the option on stderr. A missing `--path` now exits 1 (previously 2). Standalone help and version exit 0.

The supported package declaration `projectDoctor.intentionalLargeAssets` keeps its original key for compatibility with existing manifests and the owner’s app.

**Coverage in 0.8.0.** The optional module property `profile: "workspace"` enables the same layout rules as the CLI. An unknown module profile returns Unavailable and names the value. Both entry points refuse the home directory and its ancestors by directory identity, including the volume that holds home. On Windows, this includes the resolved home drive and accepts other drive roots. When home cannot be resolved, the checker still refuses filesystem roots (every drive root on Windows) and reports a non-actionable `home-not-resolved` notice.

The `home-not-resolved` JSON notice uses these message templates.

- Windows uses `Could not resolve the home folder (HOME=<value>); the home-folder guard still refuses every drive root.`
- Other platforms use `Could not resolve the home folder (HOME=<value>); the home-folder guard checked filesystem roots only.`

| Finding code | Severity and confidence | Exact message |
|---|---|---|
| `project-root-refused` | High, confirmed | `This folder is too broad to audit. Name the project folder itself.` |
| `source-not-read` | Medium, recommendation | `<n> JavaScript or TypeScript source files were not read: <paths>` |

Both findings point to `.`. A single source uses `1 JavaScript or TypeScript source file was not read: <path>`. Paths are sorted and comma-separated. More than five append ` and <m> more` after the fifth. The count covers identified eligible files. A deadline can prevent discovery of additional paths. File slots and text bytes go to the root `package.json` first, then runtime source: files at the project root, files under the root `src/`, and other source files, in path order within each group. Other package and manifest files come next and all remaining files come last. Traversal metadata needed to identify exclusions has a separate budget.

Unavailable findings use the impact `The checker cannot inspect or verify this folder.` and verification instruction `Check that --path names an existing folder you can read.`. An oversized file, binary file or unresolved link produces a notice for that skip. Independent rules can still identify a large asset or unread source. The terminal groups findings by code, protects high-severity groups and places unread source immediately after them. JSON retains each finding. The terminal quotes project-provided values within messages, escapes hidden controls and cuts lines after 300 characters with a reference to the full JSON text.

**CommonJS exports.** `auditProject`, `collectProject`, `humanReport`, `isIntentionalReferenceData` and `resolveFinding` are synchronous functions. The module also exports the `DEFAULT_LIMITS` object. A successful `resolveFinding(report, { digest, findingId })` returns `{ report, finding }`. An unmatched digest or ID returns `null`.

### Project rules and notices added in 0.4.0

The following are the exact message templates. Angle brackets mark values supplied by the scan. Both findings use severity `high`, confidence `confirmed` and file `package.json`.

| Finding code | Message |
|---|---|
| `missing-package-bin` | `package.json declares a missing bin entry: <entry>` |
| `unreadable-package-json` | `Cannot read package.json as UTF-8 JSON because <reason>.` |

The values for `<reason>` are `the file is empty`, `the file is UTF-16`, `the file contains zero bytes`, `the file contains invalid UTF-8`, `access was denied` and `the file read failed`. The UTF-16 reason requires its byte-order mark. The finding points to line 1 for an unreadable manifest and the bin declaration for a missing command.

These notices have `actionable: false` and do not count toward the findings total.

| Notice code | Message |
|---|---|
| `package-entry-not-built` | `package.json <field> entry <entry>: not built yet, cannot confirm.` |
| `file-not-checked` | `<subject> was not checked because the scan was incomplete or the path could not be verified.` |
| `import-not-checked` | `Could not check relative import <specifier> in <file>.` |
| `broken-import-limit` | `Showing 24 broken relative imports. More exist.` |
| `binary-source-skipped` | `Skipped <file> because it looks binary.` |

`<field>` is `main` or `bin`. The possible subjects are `Root README.md`, `Dependency lockfile`, `Source service worker`, `package.json main entry <entry>` and `package.json bin entry <entry>`. The overflow notice requires at least 25 broken imports. A binary-looking package.json can produce both a skipped-file notice and a finding about its encoding.

Each audit allows 1,024 additional directory listings and link-target reads for name checks. Cached results remain available after the budget runs out. A lookup that still requires disk access is reported as unchecked. External relative imports use names and file types only. An external link whose target would need inspection also gets an unchecked notice.

### Relative import notices in 0.14.0

| Code | When it appears |
|---|---|
| `import-not-built` | The first missing folder is known output. One notice per folder gives the number of relative imports that point into it and the first importer path and line. |
| `import-optional-absent` | A visibly guarded relative load is absent. |
| `import-not-checked` | The checker could not verify the relative target, for example after refusing a boundary-crossing link, when TypeScript mirror settings are unavailable, or when `createRequire` changes the lookup anchor. |

These notices are non-actionable. `package-entry-not-built` uses the same output evidence as `import-not-built`, including when the named package entry is the absent folder itself.


### Project rules and notices added in 0.5.0

| Code | Where it appears | Exact message template |
|---|---|---|
| `code-coverage` | Notice in every report | `Code rules examined <n> JavaScript/TypeScript file(s) [(<n> in test code)]. Other languages seen but not examined: <languages or none>.` |
| `code-not-examined` | Low coverage finding, recommendation | `<languages> code was not examined.` |
| `nested-packages-not-judged` | Notice | `Nested packages were not judged: <paths>.` |
| `folders-not-judged` | Notice | `Code rules excluded <n> folder(s): <paths>.` |
| `git-ignored-folders` | Notice | `Git ignore rules excluded <n> folder(s): <paths>.` |
| `package-not-examined` | Low coverage finding, recommendation | `The root package.json was not examined because <reason>.` |

The test-code count appears when positive. When discovered test files lack a complete check, the coverage notice includes their count. Findings from test code use ` (in test code)` and retain their rule code. Broken relative imports, debug residue, TODO concentration and empty catches from test code have low severity and non-confirmed confidence.

`code-not-examined` applies when unsupported languages, including Vue, Svelte and Astro, account for at least 20% of code files or at least 50 files. HTML, CSS, Sass and Less are excluded from the count.

`unreadable-entry` is an actionable grouped notice and finding for entries that cannot be inspected. It includes the count, filesystem error codes and up to ten example paths. `ENOENT` races stay quiet. Unreadable source and binary-looking JavaScript or TypeScript files can be listed in `source-not-read` and `scan.unjudgedSources`. MPEG transport streams remain binary media.

`nested-electron-package` is a non-actionable notice naming the nested package folder where Electron source rules ran.

`below-threshold` is a non-actionable notice listing nonzero console and TODO/FIXME counts below the finding thresholds. `debug-residue` starts at one executable `debugger` or four `console.log` calls. `todo-concentration` starts at eight TODO/FIXME markers in comments.

`pwa-generated-at-build` is non-actionable. It names a tool that can generate a missing manifest or service worker. A parent lockfile leaves `missing-lockfile` at low severity and recommendation confidence, with the parent relative to the scanned package.

Use the singular noun for one and plural for every other count. Paths and languages use fixed code-unit order, separated by a comma and a space. The two package processing reasons are `its nesting exceeds 256 levels` and `its metadata could not be processed`. Syntax errors in ordinary JSON retain the parser diagnostic. All four new notices carry `actionable: false`. They add no findings. The coverage notice includes recognized markup, stylesheet and component formats. The coverage finding lists only recognized programming languages, and only when zero files received JavaScript/TypeScript checks. The missing-README rule applies independently.

For several protected files, `secret-files-present` keeps the first path as its evidence location and appends the sorted paths to its verification instruction. The time bound covers collection and rules. One `scan-limit` finding names all stopping bounds. A single stopping bound retains its existing message, with a new message for the wall-clock ceiling. A verified absence remains valid after a stop. Unfinished checks are disclosed. PWA manifest and service worker absence still needs a complete search.

A regular file protected solely by its `.key` extension receives one non-actionable `zip-key-document` notice if its first four bytes match the ZIP signature. Its digest contribution is the binary size marker. Short, unreadable and nonmatching files retain the protected size marker and secret finding.

### Folder and bundle notices in 0.14.0

| Code | When it appears |
|---|---|
| `ignore-lines-not-applied` | A wildcard-only line was skipped for folder matching. The notice identifies the line in its ignore file. |
| `bundled-files-not-judged` | Runtime source with a minified name, a code line over 5,000 characters in the first 64 KiB, or a recognized webpack or Browserify marker in code was skipped by the code rules. The line and marker checks exclude comments, strings and recognized JSX text. The notices list those paths in groups of up to ten. |

Both notices are non-actionable. `git-ignored-folders` now covers nested and root rules and lists the first 20 paths and the remaining count. `folders-not-judged` also names exclusions for tool caches, nested build output and app bundles. `code-coverage` counts only files that completed both the import pass and the other code rules. Cap and bundle skips therefore do not inflate the examined count.

`secret-file-ignored` is a non-actionable notice naming protected files that match the ignore rules and whose paths are absent from a verifiable index, whose scan root has no `.git` entry, or whose real `.git` directory has no index. They leave `secret-files-present`. The remaining `secret-files-present` finding is medium and likely if all its paths are named `.npmrc` or `debug.keystore`. It is high and likely in other cases. The protected-name check also includes names ending in `.env` and keeps the documented template exceptions.
