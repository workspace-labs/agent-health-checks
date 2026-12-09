# Project Checker stack checks and verified follow-up

## Contents

- Safe static coverage
- Optional profile: workspace
- Stack adapters
- Confidence rules
- Verified checks

## Safe static coverage

Project Checker reads bounded source and configuration text. It checks project-root availability, malformed package metadata, declared entry points, relative JavaScript and TypeScript imports, risky Electron security settings, large project files, test-script presence, recognized lockfile presence, debug residue, empty catch blocks, and TODO/FIXME concentration. Generated folders, dependencies, caches, binaries, secret files, and symlinks are skipped. Escaping links are refused. Unresolved links remain visible in scan boundaries with a safe operating-system error code such as `ENOENT` for individual links.

The default 1,600 ms budget measures the checker's own user and system CPU time. Directory listing has half of that budget. Once the checker has read a runtime source, it reserves the final quarter of CPU time for judgment. Hitting either phase limit marks the scan incomplete. The wall ceiling is ten times the CPU budget and is checked between synchronous disk operations. A single disk call that hangs cannot be interrupted. The report's duration remains elapsed wall time.

Processing time varies much less than wall time. Heavy load can still change processing time, and a scan near the bound can stop on a very busy machine. A stopped scan says Incomplete, names every bound reached and keeps every finding it proved. Bounded scans can have new fingerprints and finding IDs because the collection order changed.

Relative-import checks apply to `.`, `..`, `./` and `../` specifiers after decoding the literal. The checker uses the bounded file index and then exact filesystem metadata. An explicit `../` import can receive a filename and type check outside the project. The fallback reads no target content and preserves filename-case checks on case-insensitive filesystems. A symlink that crosses the project boundary is refused and yields `import-not-checked`. A verified absence can still be confirmed after a file or byte limit. A time stop keeps absences already verified and discloses checks that could not finish.

TypeScript can resolve an emitted JavaScript import to its corresponding source or declaration. Checked 2026-11-26 against the [TypeScript module reference](https://www.typescriptlang.org/docs/handbook/modules/reference.html#file-extension-substitution).

For TypeScript importers, Project Checker looks for `.ts`, `.tsx` and `.d.ts` alternatives to `.js` or `.jsx`. It checks `.mts` and `.d.mts` for `.mjs`, and `.cts` and `.d.cts` for `.cjs`. For a JavaScript importer it requires a JavaScript target when the import names one. An import without an extension can also resolve to `.ts`, `.tsx`, `index.ts` or `index.tsx` when there is bundler evidence. This means root `tsconfig.json` or `jsconfig.json` with `allowJs: true` or `moduleResolution: "bundler"`, or a root dependency on Vite, Next.js, webpack, React Native, Expo, React Scripts, Parcel, esbuild, Vue CLI, SvelteKit or Astro. The checker requires matching case in every path segment on every platform.

For TypeScript imports, the checker checks mirrors declared in `compilerOptions.rootDirs`. It reads the root `tsconfig.json` and follows up to five relative `extends` links to admitted configuration files inside the project. An absent mirror or a relative configuration the checker could not read makes a missing import unchecked. An `extends` package name is treated as having no `rootDirs`.

React Native and Expo enable platform and image density suffix checks. Vue CLI enables extensionless lookup of `.vue` files. An absent load gets an optional-load notice when it is guarded by a one-statement `try` with `catch`, a nearby `if` checking the same path with `existsSync`, the true arm of a ternary, or the right operand of `&&` with that same direct existence check. Relative calls to a `require` created with a different anchor get an unchecked notice.

An import or package entry whose first missing folder is known output can receive a notice while build or install output is absent. Output evidence comes from `node_modules`, the conventional output names other than `vendor`, the root TypeScript `outDir`, or the project's ignore rules. The project root, `src` and `app` are excluded from the `outDir` allowance. A missing file in an existing output directory can still be confirmed.

Project metadata proves additional artifact boundaries before traversal: an Electron dependency
plus `build.directories.output`; a TypeScript dependency plus a test command's explicit `tsc
--outDir`; matching source/native Capacitor app IDs for Android's generated web
assets. These rules use documented project settings. Checked 2026-11-26 against [electron-builder directories](https://www.electron.build/docs/api/app-builder-lib.interface.configuration/#directories), the [TypeScript output directory](https://www.typescriptlang.org/tsconfig/outDir.html) and [Capacitor configuration](https://capacitorjs.com/docs/config).

Unsafe paths, source folders, and the declared app entry
are never excluded as build output. Missing, invalid, oversized, or linked metadata proves no
exclusion. Each verified exclusion is a non-actionable notice.
Metadata is read as data, never executed, with a separate maximum of 64 KiB per file, 256 KiB
total, and 256 files, lowered by the corresponding caller limits. Exhaustion produces an actionable
coverage notice. The ordinary source byte count excludes these metadata reads.

In-project and unresolved symlinks appear in notices. Escaping links also produce findings. Android APK/AAB
and TAR archives are recognized as binary, so they cannot raise an oversized-text warning; their
size still counts in large-file checks unless their artifact role is separately proven.

Files above 1 MiB produce a low-severity recommendation with their sizes. A recognized lockfile beside the root `package.json` gets a non-actionable notice with its size. Exact declared build icons, their matching iconset inputs, `-src` image masters with an optimized sibling explicitly listed in `build.files`, and ZIPs in an explicit `*-zips/` distribution folder with a matching unpacked source directory also get non-actionable notices.

Projects can declare human-facing deliverables in `package.json`. The configuration key `projectDoctor` keeps its original spelling for compatibility with existing consumers. Set `projectDoctor.intentionalLargeAssets` to an array of objects such as `{"path":"docs/guide.pdf","kind":"human-deliverable"}`. The path must name an exact in-project file, and an explicit package build allowlist must exclude it. This rule applies in every profile.

The coverage notice counts files that completed both code passes and gives the test-code count when present. All code rules apply in test paths. Test-only findings carry `(in test code)`. Broken imports, debug residue, TODO/FIXME concentration and empty catches get low severity and non-confirmed confidence there. Dynamic execution, Electron settings and protected files keep their severity and confidence. A test-path module reached from application source through resolved imports gets application treatment.

The checker judges root source first, then root `src/`, then other application source and test paths. JSON names discovered sources that were unread or did not finish both passes. The report groups filesystem errors on entries the walk could not inspect. Vanished entries with `ENOENT` stay quiet. A binary-looking JavaScript or TypeScript source is listed as unread. MPEG transport streams with a `.ts` ending retain binary treatment when the inspected prefix has the 188-byte sync pattern. When choosing the 24 broken relative imports shown in the report, the checker gives priority to the declared main and bin folders and the root `src`, `app` and `lib` trees. Reported import coverage stops where that cap prevents a complete accounting of a file's findings. Bundled and minified JavaScript and TypeScript files are named in a notice and skipped by the code rules.

Other recognized languages appear by name. A coverage finding appears when unsupported languages account for at least 20% of the code files seen or contain at least 50 files. Vue, Svelte and Astro count toward it. HTML, CSS, Sass and Less are excluded from that calculation.

Project-level package checks use the root manifest. A collected nested manifest that declares Electron enables its source rules under that package folder. The PWA checks still read only the root `package.json`. Dependency and tool-cache names apply at every depth, including `.gradle`, `.expo`, `.angular`, `.output`, `.yarn`, `.vite`, `Pods` and `.dart_tool`. The output names `dist`, `build`, `out`, `tmp`, `target`, `coverage` and `vendor` apply at the root or when the output's parent contains a regular `package.json`, `build.gradle` or `build.gradle.kts`. A folder ending in `.app` with `Contents/Info.plist` is also excluded. The folder notice names the exclusions.

A test script made only of `echo`, `exit`, `true` or `:` commands is considered unusable. An explicit source filename or test directory that can be proved absent also triggers a finding. Globs, workspace commands and runners without an explicit file argument are left for runtime verification.

Project Checker uses bounded, regular `.gitignore` files in each visited folder and the root `.git/info/exclude`. It applies Git's folder matching and ordered negation, up to 1,000 rule lines per file. The report names the file and the number of lines past the limit. If omitted rules could re-include a folder, the checker keeps it visible. An excluded parent prevents re-inclusion of a child. A wildcard-only folder exclusion gets a notice and is skipped. The checker still inspects individual files matched by ignore patterns. The `git-ignored-folders` notice lists the count and up to ten paths in the terminal, and its JSON `paths` field holds the full list. Protected and oversized files inside those folders are outside the scan. A scan starting in a repository subfolder cannot see the parent repository's ignore rules. See [Git’s ignore-file reference](https://git-scm.com/docs/gitignore).

A protected file gets a notice when the ignore rules match it and the checker can establish that it is untracked. The checker recognizes three cases. The root has no `.git` entry, a regular `.git` directory has no index yet, or a bounded regular Git index v2 or v3 has a readable path table with no matching entry. The checker reads these paths without following links. A protected `.env` in a repository subfolder scanned by itself can still produce a high finding when the ignore rule lives above the scan root. A finding made up solely of `.npmrc` and `debug.keystore` files is medium severity.

The checker does not track scope for `self`. Declaring `const self = this` in a function also suppresses top-level `self.eval(code)` in the same file.

The dynamic-code check treats bare `Function(...)` and `new Function(...)` as local calls throughout a file when it sees a `Function` parameter or a value binding from `const`, `let`, `var`, `function`, `class` or `import`. A local declaration in one scope can therefore suppress a bare global call elsewhere in the same file. Qualified calls through `window`, `globalThis`, `self` or `global` still receive the existing global receiver checks.

The checker recognizes JSX text only in `.jsx` and `.tsx` files. Text between JSX tags in a `.js` file can still be counted as code.

## Optional profile: workspace

The profile is off by default. Pass `--profile workspace` on the command line or `profile: "workspace"` to the module to apply Workspace layout exclusions. The default treats the following names as ordinary project content.

- The profile skips `.backup-install`, `.backup-pipeline`, `.proof`, `.proof-pipeline`, `.trash` and `.pipeline` at any depth. It also skips files named `*.bak` or `*.bak-*`. Protected names such as `.env.bak` retain their secret-file handling.
- Paths with an exact `demos/` segment and `skills-library/<skill>/templates/` stay in the project digest. The source rules skip them. Their large assets receive the `non-production-large-asset` notice.
- A Capacitor project's `.tablet-backup/<snapshot>` is excluded only when its summary identifies the app and a valid timestamp, includes copy metadata, and has an APK or extracted-data directory. Unverified snapshots remain visible.
- The `projectDoctor.intentionalLargeAssets` declaration described above also works with this profile.

## Stack adapters

- **JavaScript** identifies collected `.js`, `.jsx`, `.mjs` or `.cjs` files. **TypeScript** identifies collected `.ts`, `.tsx`, `.mts` or `.cts` files or a root `tsconfig.json`. The language rules cover relative imports, debug residue, empty catch blocks and risky dynamic execution. For manifest fields, see [npm’s package reference](https://docs.npmjs.com/cli/v11/configuring-npm/package-json), checked 2026-11-26.
- **React** identifies the `react` dependency. **Next.js** and **Vite** identify the corresponding dependency or a matching root configuration file. **TanStack** identifies a dependency starting with `@tanstack/`. These labels use the general rules.
- **Electron** identifies a root `electron` dependency or an Electron mention in scripts alongside a root `main` entry. Its source checks cover `nodeIntegration`, `contextIsolation`, `sandbox` and `webSecurity`. The security relevance of these settings was checked 2026-11-26 against [Electron’s security guidance](https://www.electronjs.org/docs/latest/tutorial/security).
- **PWA** identifies a root dependency on `next-pwa`, `workbox` or `workbox-webpack-plugin`. The PWA rules also recognize `vite-plugin-pwa`, `@vite-pwa/*`, `@serwist/next`, `serwist` and `@ducanh2912/next-pwa` from the root `package.json`. Next.js can supply `app/manifest.ts`, `app/manifest.js`, `app/manifest.json` or `public/manifest.json`. A recognized build integration can supply a missing manifest or worker at build time. The checker names the tool and leaves its output unchecked.
- Recognized filename extensions can add **Astro**, **C**, **C#**, **C++**, **C/C++**, **Clojure**, **CSS**, **Dart**, **Elixir**, **Erlang**, **F#**, **Go**, **Groovy**, **Haskell**, **HTML**, **Java**, **Julia**, **Kotlin**, **Less**, **Lua**, **Objective-C++**, **Objective-C/MATLAB**, **Perl**, **PHP**, **PowerShell**, **Python**, **R**, **Ruby**, **Rust**, **Sass**, **Scala**, **Shell**, **SQL**, **Svelte**, **Swift**, **Vue** or **Zig**. The corresponding code receives no language-specific checks.
- **Generic** means there was no recognized language or framework label. General checks cover README, large files, protected names and scan boundaries. **Unknown** appears if the project root could not be scanned.

Adapters intentionally prefer a small explainable rule set over broad regex guessing. Extend the scanner only with a deterministic fixture proving the rule and its false-positive boundary.

For an Electron project, `console.log` in root `scripts/` is treated as tool output only when an
explicit, understood `build.files` allowlist excludes the file and it is not the app entry. These
occurrences are disclosed together in scan notices. Executable `debugger`, imports, security
patterns, and all other source checks still apply there; packaged scripts and ordinary source
retain console detection. This rule recognizes the older `build.files` layout. The v27 electron-builder guide places those settings under `fileOptions`. Checked 2026-11-26 against [electron-builder’s configuration migration](https://www.electron.build/docs/migration/v27-config-changes/).

A Node shebang, an executable CommonJS or ES-module main guard, a declared bin, or a package script starting a file with Node, tsx, ts-node, Bun or Deno can establish a command entry. The checker follows resolved literal loads. A helper shared with application source retains the logging check, including when the root package invokes the app through its `start` script. Package commands with unrecognized options, computed paths and unresolved imports cannot establish the same evidence.

The thresholds are one executable `debugger`, four `console.log` calls, and eight TODO/FIXME markers in comments. Smaller nonzero counts that produced no finding appear in a non-actionable `below-threshold` notice. The dynamic-code rule covers direct global `Function(...)` and `new Function(...)` as well as supported global `eval` forms. Text timers, `vm` and `child_process` are outside that rule's coverage.

When the root manifest declares dependencies or development dependencies, the lockfile rule checks whether the root contains `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock` or `bun.lockb`. It checks existence without validating lockfile content or diagnosing competing lockfiles. When no root lockfile is found, it checks up to five parents without opening those files or looking above the home folder. A parent lockfile lowers the finding to a recommendation and names the parent relative to the scan root.

## Confidence rules

- **Confirmed** requires direct static proof of a broken declaration or reference.
- **Likely** requires concrete risky code or configuration but still needs runtime confirmation.
- **Recommendation** describes missing safeguards or optimization opportunities and must never be called a bug.

Severity and confidence are independent. A high-severity recommendation can matter greatly without being a confirmed defect.

## Verified checks

Tests, lint, builds, audits, and profiling may create caches or artifacts even when source files stay unchanged. Show the exact command and obtain human approval first. Prefer existing scripts already declared by the project. Record the command, exit status, relevant output, duration when useful, and any generated artifacts. Do not install missing dependencies during diagnosis unless the human separately approves installation.
