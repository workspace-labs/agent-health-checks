# Reserve CPU time for source judgment

Status: Accepted

## Context

Reading the highest-priority files first helped when file slots and text bytes ran out. It still let lower-priority reads and imports spend the last available CPU before the checker finished either rule pass on the first files. Source checks also use package and import settings from the bounded file index. Running both passes at each file open would require reading that metadata early or revisiting results after it became available.

## Decision

Keep a shared CPU budget and collect evidence in the existing order. After reading a runtime source, stop additional reads at 75 percent of the configured CPU budget. Reserve the last quarter for judgment. Check the threshold between disk operations, keeping a read that completed at the boundary. Directory listing retains its separate half-budget cutoff. Either phase can cause a `time` stop before the full CPU limit expires.

Parse the root manifest first. For each eligible source, run both rule passes in file-slot priority order: root runtime files, root `src/`, then remaining runtime source in path order. Publish up to 24 broken imports in the existing entry-folder and source-folder preference order. Keep the established coverage cutoff when an import would exceed that cap.

## Consequences

The checker can judge priority source with the collected manifest and directory evidence before later rules consume its CPU allowance. It reports unread or unjudged sources when a phase ends early. A blocked synchronous disk operation can still run past a checkpoint, and a costly priority file can use the remaining budget. The report keeps confirmed findings and shows every stopping bound.
