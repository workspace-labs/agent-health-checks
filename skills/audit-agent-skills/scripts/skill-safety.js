"use strict";

const path = require("path");

const SCRIPT_LANGUAGES = new Map([
  [".sh", "shell"], [".bash", "shell"], [".zsh", "shell"], [".ps1", "powershell"],
  [".js", "node"], [".cjs", "node"], [".mjs", "node"], [".ts", "node"], [".py", "python"],
]);

function personalPath(file) {
  const ext = path.extname(file.rel).toLowerCase();
  if (ext !== ".md" && file.rel !== "agents/openai.yaml" && !SCRIPT_LANGUAGES.has(ext)) return;
  // Consume a whole web URL before looking for local paths in its segments.
  const pattern = /\b(?:https?|ftp):\/\/[^\s<>"'`\])]+|(?<![\w./~\\-])(?:file:\/\/)?((?:\/Users\/|\/home\/|[a-z]:[\\/]Users[\\/])([\p{L}\p{N}._-]+)|\/root(?=$|[\/\s'"`),;:\]])|\x25USERPROFILE%)/giu;
  for (const match of file.text.matchAll(pattern)) {
    if (!match[1] || /^(?:username|yourname|your-name|your_name)$/i.test(match[2])) continue;
    if (/^\/Users\/Shared$/i.test(match[1])) continue;
    return { text: match[1], line: file.text.slice(0, match.index).split("\n").length };
  }
}

function* commandSources(file) {
  const ext = path.extname(file.rel).toLowerCase();
  const language = SCRIPT_LANGUAGES.get(ext);
  if (language) {
    yield { language, text: file.text, line: 1 };
  } else if (ext === ".md") {
    let fence, block, start;
    const lines = file.text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]);
      if (!fence && delimiter) {
        fence = delimiter[1];
        start = i + 2;
        const info = delimiter[2].trim().split(/\s+/)[0].toLowerCase();
        const language = /^(?:bash|sh|shell|zsh|fish|console)$/.test(info) ? "shell"
          : /^(?:powershell|pwsh|ps1)$/.test(info) ? "powershell" : "";
        block = language && { language, lines: [] };
      } else if (fence && delimiter && delimiter[1].startsWith(fence) && !delimiter[2].trim()) {
        if (block) yield { language: block.language, text: block.lines.join("\n"), line: start };
        fence = null;
      } else if (fence && block) block.lines.push(lines[i]);
    }
    if (fence && block) yield { language: block.language, text: block.lines.join("\n"), line: start };
  }
}

// Keep line breaks and offsets when removing strings and comments. The module marker
// lets the import checks distinguish built-in process functions from unrelated APIs.
function maskedCode(text, language) {
  const ignored = language === "python"
    ? /#[^\n]*|'''[\s\S]*?(?:'''|$)|"""[\s\S]*?(?:"""|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?/g
    : /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?|`(?:\\[\s\S]|[^`\\])*`?/g;
  return text.replace(ignored, token => {
    if (/^(['"])(?:node:)?child_process\1$/.test(token)) return "@builtin".padEnd(token.length);
    if (/^(['"])recursive\1$/.test(token)) return " recursive ";
    return token.replace(/[^\n]/g, " ");
  });
}

function processBindings(code) {
  const calls = new Set(), modules = new Set(["child_process"]);
  const builtins = /^(?:exec(?:Sync|File(?:Sync)?)?|spawn(?:Sync)?|fork)$/;
  for (const match of code.matchAll(/(?:\bimport\s+\{([^{}]*)\}\s+from\s+@builtin|\{([^{}]*)\}\s*=\s*require\s*\(\s*@builtin\s*\))/g)) {
    for (const entry of (match[1] || match[2] || "").split(",")) {
      const names = entry.trim().split(/\s*(?::|\bas\b)\s*/);
      if (builtins.test(names[0])) calls.add(names[1] || names[0]);
    }
  }
  for (const match of code.matchAll(/(?:\bimport\s+(?:\*\s+as\s+)?([\w$]+)\s+from\s+@builtin|\b([\w$]+)\s*=\s*require\s*\(\s*@builtin\s*\))/g)) {
    modules.add(match[1] || match[2]);
  }
  for (const match of code.matchAll(/\b([\w$]+)(?:\s*\.\s*([\w$]+))?\s*\(/g)) {
    if (match[2] ? modules.has(match[1]) && builtins.test(match[2]) : calls.has(match[1])) return match;
  }
  return /\brequire\s*\(\s*@builtin\s*\)\s*\.\s*(?:exec(?:Sync|File(?:Sync)?)?|spawn(?:Sync)?|fork)\s*\(/.exec(code);
}

function recursiveFileRemoval(code) {
  const parentheses = [];
  let currentRemoval;
  for (const match of code.matchAll(/\bfs\s*\.\s*rm(?:Sync)?\s*\(|\brecursive\s*:\s*true\b|[()]/g)) {
    if (match[0].endsWith("(")) {
      parentheses.push(currentRemoval);
      if (match[0] !== "(") currentRemoval = match;
    } else if (match[0] === ")") currentRemoval = parentheses.pop();
    else if (currentRemoval) return currentRemoval;
  }
}

function previousTokenEnd(code, at) {
  while (at > 0 && /\s/.test(code[at - 1])) at--;
  return at;
}

// A newline before a brace can start an independent statement after a call.
// Index function names and class/object member positions only in that case.
function fetchDeclarationNames(code) {
  const names = new Set(), scopes = [{ members: false, conditionals: 0 }];
  let previous = "", before = "", previousEnd = 0, valueColon = false;
  for (const token of code.matchAll(/[$\p{ID_Continue}\u200c\u200d]+|=>|\?\.|\?\?|[^\s]/gu)) {
    const word = token[0];
    const scope = scopes.at(-1);
    if (word === "class" && previous !== "." && previous !== "?.") scope.classHeader = true;
    else if (word === "?") scope.conditionals++;
    else if (word === ":") {
      valueColon = scope.members || scope.conditionals > 0;
      if (scope.conditionals) scope.conditionals--;
    } else if (word === "(" || word === "[") {
      if (previous === "class") scope.classHeader = false;
      scopes.push({ members: false, conditionals: 0 });
    } else if (word === "{") {
      const returned = /^(?:return|yield)$/.test(previous) && !/[\r\n\u2028\u2029]/.test(code.slice(previousEnd, token.index));
      const object = /^(?:=|\(|\[|,|\?|\?\?|&|\||!|default)$/.test(previous) || (previous === ":" && valueColon) || returned;
      scopes.push({ members: scope.classHeader || object, conditionals: 0 });
      scope.classHeader = false;
    } else if (word === "}" || word === ")" || word === "]") {
      if (scopes.length > 1) scopes.pop();
    } else if (word === ";") scope.classHeader = false;
    else if (word === "fetch") {
      const method = scope.members && /^(?:\{|,|;|\}|\*|async|static|get|set)$/.test(previous);
      if (method || previous === "function" || (previous === "*" && before === "function")) names.add(token.index);
    }
    before = previous;
    previous = word;
    previousEnd = token.index + word.length;
  }
  return names;
}

function nodeNetworkCall(code) {
  const calls = /(?<![$#\p{ID_Continue}\u200c\u200d])(?:(?:globalThis|window|self)\s*\??\.\s*)?fetch\s*\(|\bhttps?\s*\.\s*(?:get|request)\s*\(/gu;
  let declarations;
  for (const call of code.matchAll(calls)) {
    if (!/^https?\b/.test(call[0]) && code[previousTokenEnd(code, call.index) - 1] === ".") continue;
    if (/^fetch\b/.test(call[0])) {
      // A method or function declaration has a body after its parameter list.
      // Strings and comments have already been masked, including their parens.
      let depth = 1, end = call.index + call[0].length;
      while (end < code.length && depth) {
        const ch = code[end++];
        if (ch === "(") depth++;
        if (ch === ")") depth--;
      }
      const body = /\s*\{/y;
      body.lastIndex = end;
      if (!depth && body.test(code)) {
        if (!/[\r\n\u2028\u2029]/.test(code.slice(end, body.lastIndex))) continue;
        declarations ??= fetchDeclarationNames(code);
        if (declarations.has(call.index)) continue;
      }
    }
    return call;
  }
}

const requestMethods = new Set(["get", "post", "put", "delete", "patch", "head", "options", "request"]);

function requestsCall(code) {
  const modules = new Set(), functions = new Set();
  // Only import statements bind names. A string, comment or "from other import
  // requests" must not give a local object the meaning of the requests module.
  const imports = /(?:^|[;:])[ \t]*(?:from[ \t]+requests[ \t]+import[ \t]*(\([^)]*\)|[^;\n]+)|import[ \t]+([^;\n]+))/gm;
  for (const match of code.matchAll(imports)) {
    for (const entry of (match[1] || match[2]).replace(/^\(|\)$/g, "").split(",")) {
      const binding = /^(\w+(?:[ \t]*\.[ \t]*\w+)*)(?:\s+as\s+(\w+))?$/.exec(entry.trim());
      if (!binding) continue;
      const [, original, alias] = binding;
      if (match[2] && original === "requests") modules.add(alias || original);
      if (match[2] && !alias && /^requests[ \t]*\./.test(original)) modules.add("requests");
      if (match[1] && requestMethods.has(original)) functions.add(alias || original);
    }
  }
  if (!modules.size && !functions.size) return;
  const calls = /\b([A-Za-z_]\w*)(?:\s*\.\s*(\w+))?\s*\(/g;
  for (const call of code.matchAll(calls)) {
    const matches = call[2] ? modules.has(call[1]) && requestMethods.has(call[2]) : functions.has(call[1]);
    if (!matches) continue;
    const end = previousTokenEnd(code, call.index);
    if (code[end - 1] !== "." && !/\bdef$/.test(code.slice(Math.max(0, end - 4), end))) return call;
  }
}

function inspectProgram(source, record) {
  const code = maskedCode(source.text, source.language);
  function add(rule, match) {
    if (!match) return;
    const evidence = source.text.slice(match.index, match.index + match[0].length);
    record(rule, evidence, source.line + code.slice(0, match.index).split("\n").length - 1);
  }
  if (source.language === "python") {
    add("destructive", /\bshutil\s*\.\s*rmtree\s*\(/.exec(code));
    add("execution", /\b(?:subprocess\s*\.\s*(?:run|Popen|call|check_call|check_output|getoutput|getstatusoutput)|os\s*\.\s*system|eval)\s*\(/.exec(code));
    add("network", requestsCall(code) || /\burllib\s*\.\s*request\s*\.\s*(?:urlopen|urlretrieve)\s*\(/.exec(code));
  } else {
    add("destructive", recursiveFileRemoval(code));
    add("execution", processBindings(code) || /\beval\s*\(/.exec(code));
    add("network", nodeNetworkCall(code));
  }
}

// Skip wrapper options together with any separate operand. An option operand
// named like a command is data, as are the arguments after the real command.
const wrapperOperands = {
  sudo: /^(?:-[ughpCT]|--(?:user|group|host|prompt|close-from|command-timeout))$/,
  xargs: /^(?:-[0oprtx]*[aEdIJLnPRsS]|--(?:arg-file|delimiter|max-(?:args|chars|procs)|process-slot-var))$/,
  nice: /^(?:-n|--adjustment)$/,
  time: /^(?:-[fo]|--(?:format|output))$/,
  timeout: /^(?:-[ks]|--(?:kill-after|signal))$/,
  nohup: /^$/,
};

function destructiveCommandIndex(words, start) {
  while (start < words.length) {
    const wrapper = words[start].value.split("/").pop();
    if (!Object.hasOwn(wrapperOperands, wrapper)) break;
    start++;
    while (start < words.length && /^-./.test(words[start].value)) {
      const flag = words[start++].value;
      if (flag === "--") break;
      if (wrapperOperands[wrapper].test(flag)) start++;
    }
    if (wrapper === "timeout") start++; // duration
  }
  return start;
}

function forcedGitClean(args, start) {
  let force = false;
  for (let i = start; i < args.length; i++) {
    const option = args[i];
    if (option === "--") break;
    if (option === "--dry-run") return false;
    if (option === "--force") force = true;
    if (option === "--exclude") i++;
    if (!/^-[^-]/.test(option)) continue;
    // Short flags can share a word. Everything after e is its pattern.
    const flags = /^-([dfinqxX]*)(e)?/.exec(option);
    if (flags[1].includes("n")) return false;
    if (flags[1].includes("f")) force = true;
    if (flags[2] && flags[0] === option) i++;
  }
  return force;
}

const gitValueOptions = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"]);
const gitSwitches = new Set(["-p", "-P", "--paginate", "--no-pager", "--bare", "--no-replace-objects",
  "--no-lazy-fetch", "--no-optional-locks", "--no-advice", "--literal-pathspecs", "--glob-pathspecs",
  "--noglob-pathspecs", "--icase-pathspecs"]);

function destructiveGit(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) {
    const flag = args[i];
    if (gitValueOptions.has(flag)) i += 2;
    else if (gitSwitches.has(flag) || /^--(?:git-dir|work-tree|namespace|config-env|exec-path)=/.test(flag)) i++;
    else return false;
  }
  const command = args[i++];
  if (command === "clean") return forcedGitClean(args, i);
  return (command === "reset" && args.includes("--hard", i)) || (command === "push" && args.includes("--force", i));
}

function helpOnly(args) {
  return args.length === 1 && ["--help", "--version", "-V"].includes(args[0]);
}

function ddWithInputRedirection(words, start) {
  // An input redirection can touch the command, precede it, or name a file
  // beginning with "of=". Only the remaining command words are dd operands.
  const remaining = [];
  let skipInput = false;
  for (const word of words.slice(start)) {
    const parts = word.raw.match(/(?:[^<'"\\]|\\.|"(?:\\.|[^"\\])*"?|'[^']*'?)+|<+/g);
    for (const part of parts || []) {
      if (part.startsWith("<")) skipInput = true;
      else if (skipInput) skipInput = false;
      else remaining.push({ value: part.replace(/(['"])(.*?)\1/g, "$2") });
    }
  }
  const command = destructiveCommandIndex(remaining, 0);
  if (remaining[command]?.value.split("/").pop().toLowerCase() === "dd") {
    return remaining.slice(command + 1).some(word => /^(?:if|of)=/.test(word.value));
  }
}

function isDestructive(words, start) {
  if (words.some(word => word.raw.includes("<"))) {
    const redirected = ddWithInputRedirection(words, start);
    if (redirected !== undefined) return redirected;
  }
  start = destructiveCommandIndex(words, start);
  if (start >= words.length) return false;
  const name = words[start].value.split(/[\\/]/).pop().toLowerCase();
  const params = words.slice(start + 1);
  const args = params.map(word => word.value);
  const delimiter = args.indexOf("--");
  const options = delimiter < 0 ? args : args.slice(0, delimiter);
  const flags = options.filter(option => /^-[^-]/.test(option)).join("");
  const force = flags.includes("f") || options.includes("--force");
  switch (name) {
    case "rm": return force && (/[rR]/.test(flags) || options.includes("--recursive"));
    case "find": return args.includes("-delete");
    case "git": return destructiveGit(args);
    case "dd": return args.some(arg => /^(?:if|of)=/.test(arg));
    case "diskutil": return /^(?:eraseDisk|eraseVolume|zeroDisk|randomDisk|secureErase|partitionDisk|reformat)$/i.test(args[0]) ||
      (/^apfs$/i.test(args[0]) && /^(?:eraseVolume|deleteVolume)$/i.test(args[1]));
    case "remove-item": return params.some(word => /^-recurse$/i.test(word.raw));
    default: return /^mkfs(?:\.[a-z0-9_-]+)?$/.test(name) && !helpOnly(args);
  }
}

function inspectShell(source, record) {
  // Split commands at unquoted operators. Quoted command names and flags are words.
  const tokens = /\\\r?\n|(?:[^\s;&|()'"\\#]|\\[^\n]|"(?:\\.|[^"\\])*"?|'[^']*'?)+|#[^\n]*|&&|\|\||[;&|()\n]/g;
  let words = [], pipeFromDownload = false, line = source.line, commandLine = line;
  function endCommand(separator) {
    let start = 0;
    while (start < words.length) {
      const word = words[start].value;
      if (word === "sudo") {
        start++;
        while (start < words.length && words[start].value.startsWith("-")) {
          const flag = words[start++].value;
          if (/^-(?:u|g|h|p|C|T)$/.test(flag)) start++;
        }
      } else if (/^(?:if|elif|then|else|do|command|env|\$)$/.test(word) || /^\w+=/.test(word)) start++;
      else break;
    }
    if (start >= words.length) {
      if (separator !== "\n") pipeFromDownload = false;
    } else {
      const name = words[start].value.split(/[\\/]/).pop().toLowerCase();
      const params = words.slice(start + 1);
      const args = params.map(w => w.value);
      const download = ["curl", "wget", "invoke-webrequest"].includes(name) && !helpOnly(args);
      const installs = (name === "npm" && /^(?:install|i|ci)$/.test(args.find(a => !a.startsWith("-")))) ||
        (name === "npx" && args.some(a => !a.startsWith("-"))) ||
        (/^pip(?:3(?:\.\d+)?)?$/.test(name) && args.includes("install")) ||
        (/^python(?:3(?:\.\d+)?)?$/.test(name) && args.join(" ").includes("-m pip install"));
      if (download || installs) record("network", words[start].value, commandLine);
      if (pipeFromDownload && /^(?:sh|bash|zsh|dash|ksh|pwsh|powershell)$/.test(name)) record("execution", words[start].value, commandLine);
      if (isDestructive(words, start)) {
        record("destructive", words[start].value, commandLine);
      }
      pipeFromDownload = separator === "|" && download;
    }
    words = [];
  }
  for (const match of source.text.matchAll(tokens)) {
    const token = match[0];
    if (/^(?:&&|\|\||[;&|()\n])$/.test(token)) endCommand(token);
    else if (!token.startsWith("#") && !/^\\\r?\n$/.test(token)) {
      if (!words.length) commandLine = line;
      words.push({ raw: token, value: token.replace(/(['"])(.*?)\1/g, "$2") });
    }
    line += token.split("\n").length - 1;
  }
  endCommand("");
}

function contentSafety(file) {
  const found = {};
  function record(rule, text, line) {
    if (!found[rule]) found[rule] = { text, line };
  }
  for (const source of commandSources(file)) {
    if (source.language === "shell" || source.language === "powershell") inspectShell(source, record);
    else inspectProgram(source, record);
  }
  return found;
}

module.exports = { personalPath, contentSafety };
