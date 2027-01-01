const RTF_CHUNK = 0x8000;

const SKIP_DESTINATIONS: ReadonlySet<string> = new Set([
  "fonttbl",
  "colortbl",
  "stylesheet",
  "info",
  "pict",
  "object",
  "header",
  "footer",
  "footnote",
  "generator",
  "listtable",
  "listoverridetable",
  "rsidtbl",
  "themedata",
  "colorschememapping",
  "latentstyles",
  "datastore",
  "xmlnstbl",
  "fldinst",
]);

const WORD_REPLACEMENTS: Record<string, string> = {
  par: "\n",
  line: "\n",
  tab: " ",
  bullet: "- ",
  emdash: "—",
  endash: "–",
  lquote: "‘",
  rquote: "’",
  ldblquote: "“",
  rdblquote: "”",
};

const SYMBOL_OUTPUT: Record<string, string> = {
  "~": " ",
  _: "-",
  "\\": "\\",
  "{": "{",
  "}": "}",
};

type IRtfState = {
  readonly out: string[];
  ignore: boolean;
  readonly stack: boolean[];
  atStart: boolean;
};

const decodeLatin1 = (bytes: Uint8Array) => {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += RTF_CHUNK) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + RTF_CHUNK)));
  }
  return chunks.join("");
};

const isLetter = (char: string) => {
  return (char >= "a" && char <= "z") || (char >= "A" && char <= "Z");
};

const isDigit = (char: string) => char >= "0" && char <= "9";

const readHexByte = (text: string, index: number) => {
  const hex = text.slice(index, index + 2);
  if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
  return Number.parseInt(hex, 16);
};

const appendUnicode = (state: IRtfState, param: number) => {
  if (state.ignore) return;
  const code = param < 0 ? param + 65536 : param;
  state.out.push(String.fromCharCode(code));
};

const appendWordReplacement = (state: IRtfState, word: string) => {
  const replacement = WORD_REPLACEMENTS[word];
  if (state.ignore || replacement === undefined) return;
  state.out.push(replacement);
};

const isSkippedDestination = (state: IRtfState, word: string) => {
  return state.atStart && SKIP_DESTINATIONS.has(word);
};

const handleControlWord = ({
  state,
  word,
  param,
}: {
  readonly state: IRtfState;
  readonly word: string;
  readonly param: number;
}) => {
  if (isSkippedDestination(state, word)) {
    state.ignore = true;
    return;
  }
  state.atStart = false;
  if (word === "u") {
    appendUnicode(state, param);
    return;
  }
  appendWordReplacement(state, word);
};

const markIgnorableDestinationGroup = (state: IRtfState) => {
  if (state.atStart) state.ignore = true;
  state.atStart = false;
};

const applyControlSymbol = ({
  state,
  symbol,
}: {
  readonly state: IRtfState;
  readonly symbol: string;
}) => {
  if (symbol === "*") {
    markIgnorableDestinationGroup(state);
    return;
  }
  state.atStart = false;
  if (state.ignore) return;
  const output = SYMBOL_OUTPUT[symbol];
  if (output !== undefined) state.out.push(output);
};

const readNumber = ({
  text,
  index,
}: {
  readonly text: string;
  readonly index: number;
}) => {
  let cursor = index;
  let raw = "";
  if (text[cursor] === "-") {
    raw += "-";
    cursor += 1;
  }
  while (isDigit(text[cursor] ?? "")) {
    raw += text[cursor];
    cursor += 1;
  }
  return { raw, cursor };
};

const readWord = ({
  text,
  index,
}: {
  readonly text: string;
  readonly index: number;
}) => {
  let cursor = index;
  let word = "";
  while (isLetter(text[cursor] ?? "")) {
    word += text[cursor];
    cursor += 1;
  }
  return { word, cursor };
};

const consumeHexControl = ({
  text,
  index,
  state,
}: {
  readonly text: string;
  readonly index: number;
  readonly state: IRtfState;
}) => {
  const byte = readHexByte(text, index + 2);
  if (byte === null) return index + 2;
  if (!state.ignore) state.out.push(String.fromCharCode(byte));
  return index + 4;
};

const consumeWordControl = ({
  text,
  index,
  state,
}: {
  readonly text: string;
  readonly index: number;
  readonly state: IRtfState;
}) => {
  const parsed = readWord({ text, index: index + 1 });
  const number = readNumber({ text, index: parsed.cursor });
  let cursor = number.cursor;
  if (text[cursor] === " ") cursor += 1;
  handleControlWord({
    state,
    word: parsed.word,
    param: Number(number.raw || "0"),
  });
  if (parsed.word !== "u" || text[cursor] !== "?") return cursor;
  return cursor + 1;
};

const consumeControl = ({
  text,
  index,
  state,
}: {
  readonly text: string;
  readonly index: number;
  readonly state: IRtfState;
}) => {
  const next = text[index + 1] ?? "";
  if (next === "'") return consumeHexControl({ text, index, state });
  if (!isLetter(next)) {
    applyControlSymbol({ state, symbol: next });
    return index + 2;
  }
  return consumeWordControl({ text, index, state });
};

const openGroup = ({
  state,
  index,
}: {
  readonly state: IRtfState;
  readonly index: number;
}) => {
  state.stack.push(state.ignore);
  state.atStart = true;
  return index + 1;
};

const closeGroup = ({
  state,
  index,
}: {
  readonly state: IRtfState;
  readonly index: number;
}) => {
  state.ignore = state.stack.pop() ?? false;
  state.atStart = false;
  return index + 1;
};

const isLineBreakChar = (char: string) => char === "\r" || char === "\n";

const appendPlain = ({
  state,
  char,
  index,
}: {
  readonly state: IRtfState;
  readonly char: string;
  readonly index: number;
}) => {
  if (!isLineBreakChar(char) && !state.ignore) state.out.push(char);
  state.atStart = false;
  return index + 1;
};

const consumeRtfChar = ({
  text,
  index,
  state,
}: {
  readonly text: string;
  readonly index: number;
  readonly state: IRtfState;
}) => {
  const char = text[index] ?? "";
  if (char === "{") return openGroup({ state, index });
  if (char === "}") return closeGroup({ state, index });
  if (char === "\\") return consumeControl({ text, index, state });
  return appendPlain({ state, char, index });
};

/** Best-effort RTF to plain-text/Markdown conversion for small documents. */
export const convertRtfToMarkdown = ({
  bytes,
}: {
  readonly bytes: Uint8Array;
}) => {
  const text = decodeLatin1(bytes);
  const state: IRtfState = {
    out: [],
    ignore: false,
    stack: [],
    atStart: true,
  };
  let index = 0;
  while (index < text.length) {
    index = consumeRtfChar({ text, index, state });
  }
  return state.out
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};
