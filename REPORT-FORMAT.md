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

### Skill findings in 0.18.0

`invalid-field-type` is a structure error. The message is `<field> must be <expected>, found <shape>` at the field's line in `SKILL.md`. A null `license`, `compatibility` or `metadata` is treated as omitted. For supplied values, `license` and `compatibility` require text and `metadata` requires a map. A wrong shape gives the skill a Broken verdict.

Name format and folder matching use the decoded YAML name, including spaces inside quotes and trailing Unicode spaces in a plain scalar. YAML discards trailing ASCII spaces and tabs in plain names. An empty name gives only `missing-name`. The 1,024-character description limit counts Unicode code points. A supplementary character such as an emoji counts once.

Markdown link destinations decode semicolon-terminated HTML character references and backslash-escaped ASCII punctuation once. The checker supports 32 nested square-bracket pairs in a label, counting the outer pair, and 32 nested parenthesis pairs inside a destination. A label nested deeper than 32 pairs is skipped and gives no finding. A linked image checks both the image and the link destination. When one inline link encloses another, only the inner link counts.

A reference definition can put its destination on the next line. The finding points to that line. A new block or a standalone ordered list marker such as `10.` ends the definition. List continuation paragraphs use the item's content indentation.

A Markdown block comment starts within three spaces of the document or container margin and ends at `-->` or the end of its container. An inline comment needs a closing `-->` in the same paragraph. An unmatched inline opener remains literal text. YAML comments in frontmatter and `agents/openai.yaml` contribute no references. Shell fences skip Markdown link syntax and still check standalone bundled command paths. A missing conventional bundle path in an indented code example still produces `broken-reference`.

A folder containing only `.DS_Store`, `Thumbs.db` or `desktop.ini` is empty for skill discovery. An ordinary draft file in a candidate folder still triggers `missing-skill-md` when the guide is absent.

The trigger-word check reads English wording only. A description without a recognized term gets `unclear-trigger` at info severity (NOTE), which leaves the verdict and exit code unchanged. `thin-description` remains a review finding.

The safety codes retain review severity and exit 2. `destructive-command` covers disk formatting, APFS volume erasure and deletion, disk writes, forced Git cleanup and recognized command wrappers. Git global options can precede cleanup. A clean dry run or a help-only or version-only formatter invocation stays quiet. `network-access` recognizes bare JavaScript fetch calls and global receivers with direct or optional access. Python requests calls count when an import binds the package or the method, including an unaliased import of a requests submodule. The full operation and language table is in the [compatibility notes](skills/audit-agent-skills/references/compatibility.md).

## Project Checker report

| Top-level keys | Value |
|---|---|
| `schemaVersion`, `checkerVersion`, `readOnly` | Schema number `1`, checker release string, `true`. |
| `projectId`, `projectName`, `root` | Identifier, display name and absolute path. Accessible roots use their real path. |
| `digest` | 64 lowercase hexadecimal characters, produced by SHA-256. |
| `status`, `statusKey`, `stack` | Display label, machine key and array of detected stack labels. An unavailable root reports `["Unknown"]`. |
| `summary` | Integer counts named `findings`, `confirmed`, `likely`, `recommendation` and `high`. The last counts both high and critical findings. |
| `findings`, `notices` | Arrays. Each notice carries `code` and `message` and may include `actionable`, `classification`, `count`, `paths` and `size`. A path-list notice carries its full list in `paths`. Its terminal line shows the count and up to ten example paths. |
| `limits` | Numeric bounds named `maxFiles`, `maxFileBytes`, `maxTotalBytes` and `maxDurationMs`. |
| `scan` | Contains `complete`, `stoppedBy` and `unjudgedSources`. `complete` is false if a bound stopped the audit or the project was unavailable. `stoppedBy` lists each reached scan bound in this order: `files`, `bytes`, `time`, `wall`. `unjudgedSources` lists every discovered eligible source path whose read or code checks did not finish, including test code, sorted by path. These fields do not affect the digest or finding IDs. |
| `fileCount`, `totalBytes`, `durationMs`, `disclaimer` | Collected file count, bytes counted by the scan, elapsed wall time for the whole audit in milliseconds (including rules and report preparation) and a static-analysis disclaimer. |

`root` contains the full folder path, including the account name when the path is inside a user directory.

`durationMs` is measured on each run and can change even when the project stays the same, so compare reports without it.

Status keys and labels are `healthy` (Healthy), `watch` (Watch), `attention` (Needs attention) and `unavailable` (Unavailable). A confirmed or high/critical finding produces Needs attention. Other findings produce Watch. An accessible project with zero findings reports Healthy.

Each finding has `code`, `category`, `severity`, `confidence`, `message`, `file`, `line`, `impact`, `verify`, `recommendation` and `id`. Severity ranks are `critical`, `high`, `medium` and `low`. The current rules emit the latter three. Confidence values are `confirmed`, `likely` and `recommendation`. The file is a project-relative path with forward slashes, or `.` for project-level evidence. Lines begin at 1. A counted finding also carries `locations` with up to 50 objects containing `file` and `line`, in path and line order. Large-file locations also carry `size` in bytes. When the array is capped, `moreLocations` gives the number left out.

**Identity.** Resolve a project finding using the report's `digest` together with its finding `id`. The ID is the first 24 lowercase hex characters of SHA-256 over the UTF-8 JSON object containing `reportDigest` followed by the ten finding fields listed above in order, ending with `recommendation`. A change to any of those ten fields or to the report digest changes the ID. `locations`, `moreLocations` and notice `paths` are outside the ten fields and do not feed the digest. Project findings have no axis or list of install locations.

The report digest hashes the collected relative paths paired with their file digests, sorted in UTF-16 code-unit order on the paths. A NUL separates each path and digest and each pair. Read file bytes contribute a SHA-256 hex digest. Any raw byte change to a read file, including a change from LF to CRLF, changes the digest and all finding IDs. Binary files, protected names and oversized files contribute size markers such as `binary:3`, `secret:4` and `oversized:5`. An empty collection hashes `empty:<real root>`. An unavailable root hashes `unavailable:<requested absolute path>:<diagnostic>`. For a filesystem failure, the diagnostic uses its error code, or `UNKNOWN` when unavailable. Desktop metadata files (`.DS_Store`, `Thumbs.db`, and `desktop.ini`) contribute neither paths nor bytes.

**CLI.** Use `node scripts/audit-project.js --path <folder>` with optional `--json`, `--id <id>`, `--name <name>`, `--profile workspace`, `--max-files <n>`, `--max-file-bytes <n>`, `--max-total-bytes <n>` and `--max-duration-ms <n>`. All value options accept either a space or an equals sign. Limits are positive decimal whole numbers. Defaults are 2,400 files including links, 524,288 bytes per file, 14 MiB of text in total and 1,600 ms of checker CPU time (user plus system). Directory listing uses at most half the CPU budget. Once a runtime source has been read, the collector stops additional reads at three quarters of the configured CPU budget to leave time for judgment. Reaching either phase limit marks the scan incomplete even if judgment finishes below the full CPU limit. If listing stops early, the checker can continue with the files found so far. The wall-clock ceiling is ten times the CPU limit, 16,000 ms by default, and is checked between disk operations. A disk operation already in progress can run past the ceiling. Files detected as binary by extension or by sniffing do not consume the text budget.

Healthy and Watch exit 0. Needs attention exits 2. An inaccessible or refused folder prints an Unavailable report and exits 1. A scan stopped by a bound prints an Incomplete line under the status and names each stopping bound with its numeric limit. Every proved finding remains in the report. Findings that give Needs attention keep that status and exit 2, even when no runtime source finished both passes.

A CPU or wall stop gives Unavailable and exit 1 when a project has eligible runtime source, none of it finished both rule passes, and the verdict would otherwise be Watch or Healthy. If no eligible runtime source was found, a CPU or wall stop still gives Unavailable and exit 1 when it cut the directory listing short or prevented any file from being judged, provided the verdict would otherwise be Watch or Healthy.

Unknown options, missing values, invalid profiles and invalid limits produce a diagnostic and usage on stderr and exit 1. Repeating a value option exits 1 and prints a single diagnostic naming the option on stderr. A missing `--path` now exits 1 (previously 2). Standalone help and version exit 0.

The supported package declaration `projectDoctor.intentionalLargeAssets` keeps its original key for compatibility with existing manifests and the owner’s app.

**Coverage in 0.8.0.** The optional module property `profile: "workspace"` enables the same layout rules as the CLI. An unknown module profile returns Unavailable and identifies the invalid option. Both entry points refuse the home directory and its ancestors by directory identity, including the volume that holds home. On Windows, this includes the resolved home drive and accepts other drive roots. When home cannot be resolved, the checker still refuses filesystem roots (every drive root on Windows) and reports a non-actionable `home-not-resolved` notice.

File and directory read diagnostics use project-relative names and error codes. A failed root lookup identifies the root as `.` in its diagnostic. The `home-not-resolved` notice is the exception that shows a machine path. It includes the configured `HOME` value so the person can identify the setting that failed.

- Windows uses `Could not resolve the home folder (HOME=<value>); the home-folder guard still refuses every drive root.`
- Other platforms use `Could not resolve the home folder (HOME=<value>); the home-folder guard checked filesystem roots only.`

The broad-root refusal and unread-source summary point to `.`. A single unread source uses `1 JavaScript or TypeScript source file was not read: <path>`. Paths are sorted and comma-separated. More than five append ` and <m> more` after the fifth. The count covers identified eligible files. A deadline can prevent discovery of additional paths. File slots and text bytes go to the root `package.json` first, then runtime source: files at the project root, files under the root `src/`, and other source files, in path order within each group. Other package and manifest files come next and all remaining files come last. Traversal metadata needed to identify exclusions has a separate budget.

Unavailable findings use the impact `The checker cannot inspect or verify this folder.` and verification instruction `Check that --path names an existing folder you can read.`. An oversized file, binary file or unresolved link produces a notice for that skip. Independent rules can still identify a large asset or unread source. The terminal groups findings by code, protects high-severity groups and places unread source immediately after them. It shows up to five locations for each counted finding and up to five distinct import examples for a group of broken imports. An omitted-findings line directs readers to `--json`, which retains every emitted finding and up to 50 locations per counted finding. The terminal quotes project-provided values within messages, escapes hidden controls and cuts lines after 300 characters with a reference to the full JSON text.

**CommonJS exports.** `auditProject`, `collectProject`, `humanReport`, `isIntentionalReferenceData` and `resolveFinding` are synchronous functions. The module also exports the `DEFAULT_LIMITS` object. A successful `resolveFinding(report, { digest, findingId })` returns `{ report, finding }`. An unmatched digest or ID returns `null`.

### Project Checker codes

For findings, severity and confidence refer to the main application evidence. Rules that also tag test-code evidence can use a lower severity and confidence for that evidence. A dash means that a code has no finding severity or confidence. Classification labels describe why an entry was handled a certain way and are separate from rule codes.

| Code | Meaning | Severity | Confidence | Notice also counts as a finding? |
|---|---|---|---|---|
| `below-threshold` | Console or TODO/FIXME counts stayed below their finding threshold. | — | — | No |
| `binary-source-skipped` | A file was skipped because it was recognized as binary. | — | — | No |
| `broken-import-limit` | The scan found more than 24 broken relative imports. | — | — | No |
| `broken-relative-import` | A required relative target could not be resolved. Test-code findings use low severity and likely confidence. | High | Confirmed | Finding only |
| `bundled-files-not-judged` | Minified or bundled source was retained in the inventory and skipped by code rules. | — | — | No |
| `code-coverage` | Number of files that completed both code passes, test-code coverage and recognized unchecked languages. | — | — | No |
| `code-not-examined` | Recognized programming languages outside JavaScript and TypeScript meet the coverage threshold. | Low | Recommendation | Finding only |
| `debug-residue` | At least one executable debugger or four console.log calls remain. | Low | Recommendation | Finding only |
| `dynamic-code-execution` | An executable dynamic evaluation primitive was found. | High | Likely | Finding only |
| `electron-context-isolation` | An Electron renderer disables context isolation. | High | Likely | Finding only |
| `electron-node-integration` | An Electron renderer enables Node integration. | High | Likely | Finding only |
| `electron-sandbox-disabled` | An Electron renderer explicitly disables sandboxing. | High | Likely | Finding only |
| `electron-web-security` | An Electron renderer disables web security. | High | Likely | Finding only |
| `empty-catch` | An empty catch block discards its error. Test-code findings use low severity. | Medium | Likely | Finding only |
| `file-not-checked` | A name check was inconclusive, a package entry points to an absolute path, directory listing stopped, or file reading stopped to reserve time for code rules. | — | — | No |
| `folders-not-judged` | Code rules excluded recognized output, cache, dependency or sample directories. | — | — | No |
| `git-ignored-folders` | Root or nested Git ignore rules excluded folders from the scan. | — | — | No |
| `home-not-resolved` | The configured home could not be resolved and the filesystem-root refusal still applies. | — | — | No |
| `ignore-lines-not-applied` | Broad Git ignore lines or lines beyond the supported bound were left unapplied. | — | — | No |
| `import-not-built` | A relative import points into known output that has yet to be built. | — | — | No |
| `import-not-checked` | The checker could not verify a relative target or its lookup anchor. | — | — | No |
| `import-optional-absent` | A visibly guarded relative load is absent. | — | — | No |
| `intentional-large-asset` | Project evidence explains why a large asset is intentionally retained. | — | — | No |
| `large-project-files` | Files over 1 MiB remain after excluding protected names, known root lockfiles and classified assets. | Low | Recommendation | Finding only |
| `large-root-lockfile` | A recognized lockfile beside the root package.json is over 1 MiB. The notice gives its size in bytes in `size`. | — | — | No |
| `malformed-package-json` | The root manifest is invalid JSON. The checker reports its one-based line and column. | High | Confirmed | Finding only |
| `metadata-limit` | Artifact metadata reached its separate bound and unverified paths stayed in the scan. | Low | Recommendation | Yes |
| `missing-lockfile` | Declared dependencies have no recognized root lockfile. A recognized lockfile above the package reduces the rank to low and recommendation. | Medium | Likely | Finding only |
| `missing-package-bin` | A declared package command resolves to a missing project file. | High | Confirmed | Finding only |
| `missing-package-entry` | The declared package main entry resolves to a missing project file. | High | Confirmed | Finding only |
| `missing-readme` | No recognized README was found at the root. | Low | Recommendation | Finding only |
| `missing-test-script` | The package lacks a usable test script. | Medium | Recommendation | Finding only |
| `nested-electron-package` | A nested manifest enabled Electron source checks within its package. | — | — | No |
| `nested-packages-not-judged` | Nested manifests did not receive project-level package checks. | — | — | No |
| `non-production-large-asset` | Large files under non-production trees were excluded from the large-file finding. | — | — | No |
| `oversized-text` | A text file exceeded the per-file read limit. | — | — | No |
| `package-entry-not-built` | A package entry points into known output that has yet to be built. | — | — | No |
| `package-not-examined` | The root package metadata could not be used for package checks. | Low | Recommendation | Finding only |
| `project-artifact-excluded` | Recognized generated or packaged project material was excluded. | — | — | No |
| `project-root-refused` | The requested root was too broad to scan. | High | Confirmed | Finding only |
| `project-unavailable` | The root is unavailable or module usage is invalid. A separate notice of this code means a time bound stopped judgment before any file was judged. | High on finding | Confirmed on finding | No |
| `pwa-generated-at-build` | A configured tool can generate the web manifest or service worker at build time. | — | — | No |
| `pwa-missing-manifest` | PWA tooling is present and the web manifest was not found. | Medium | Likely | Finding only |
| `pwa-missing-worker` | PWA tooling is present and no source service worker was found. | Medium | Recommendation | Finding only |
| `scan-limit` | One or more listing, byte, CPU or wall-clock bounds stopped the scan. | Low | Recommendation | Yes |
| `secret-file-ignored` | Git ignores a protected-name file whose path is absent from the checked index or which is in a project without an index. Its contents were not read. | — | — | No |
| `secret-files-present` | A protected name signals a possible secret. Its contents were not read. Only .npmrc or debug.keystore evidence uses medium severity. | High or medium | Likely | Finding only |
| `source-not-read` | Some eligible JavaScript or TypeScript source did not complete reading or code judgment. | Medium | Recommendation | Finding only |
| `symlink-escape` | The checker refused a link leaving the project. | Medium | Likely | Yes |
| `symlink-skipped` | The checker skipped an in-project link. | — | — | No |
| `symlink-unresolved` | A link could not be resolved. | — | — | No |
| `todo-concentration` | At least eight TODO or FIXME markers appear in comments. | Low | Recommendation | Finding only |
| `tooling-console-output` | Console calls belong to tools excluded by the explicit Electron packaging list. | — | — | No |
| `unreadable-directory` | A directory listing failed without a filesystem error code. | Low | Recommendation | Yes |
| `unreadable-entry` | Listed entries or directories could not be inspected. Known disappearance races stay quiet. | Low | Recommendation | Yes |
| `unreadable-file` | A regular file could not be opened or read after discovery. | Low | Recommendation | Yes |
| `unreadable-package-json` | The root manifest could not be read as nonempty UTF-8. | High | Confirmed | Finding only |
| `workspace-artifact-excluded` | The workspace profile excluded a recognized backup or other Workspace artifact. | — | — | No |
| `zip-key-document` | A file protected only by its .key suffix was recognized as a ZIP-format document from its first four bytes. | — | — | No |

### Package, source and boundary details

An absolute bin declaration is reported as unchecked by its command key, or as `package.json bin entry` for a plain string. The notice omits the absolute path itself.

Manifest syntax uses `package.json is not valid JSON (line <l>, column <c>).` The finding still points to line 1. Manifest encoding and read failures distinguish empty files, UTF-16 byte-order marks, zero bytes, invalid UTF-8, access denial and other read failures. Package processing notices can also identify a nesting depth above 256 levels or metadata that could not be processed.

Known generated package entries and relative imports share the same output evidence. An internal directory import uses a package manifest only when that manifest was already collected.

The checker allows 1,024 additional directory listings and link-target reads for name checks. Cached results remain available after the budget runs out. Relative imports that resolve outside the scan root use filename and file-type checks without reading outside file contents. Links leaving the project are refused.

Coverage includes recognized markup, style and component formats. The unchecked programming-language finding applies when unsupported code accounts for at least 20% of eligible source files or at least 50 files. It excludes HTML, CSS, Sass and Less. Findings in test code carry ` (in test code)`. The missing-README rule applies independently.

A bounded scan retains verified findings. The scan-limit finding names all reached bounds. PWA absence findings require the corresponding search to be complete. A root refusal or unavailable root points to `.` and recommends verifying an existing readable folder.

Minified names, recognized webpack or Browserify markers and code lines over 5,000 characters in the first 64 KiB can identify bundled source. The marker and long-line checks exclude comments, strings and recognized JSX text. Protected-name template exceptions still apply. A short, unreadable or nonmatching .key file retains its protected-name handling.
