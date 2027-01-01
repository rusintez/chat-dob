import { describe, expect, it } from "bun:test";

import { convertRtfToMarkdown } from "../src/rag/rtf.ts";

const toBytes = (text: string) => new TextEncoder().encode(text);

describe("convertRtfToMarkdown", () => {
  it("extracts plain text and skips destination groups", () => {
    const rtf = [
      "{\\rtf1\\ansi\\deff0",
      "{\\fonttbl{\\f0 Arial;}}",
      "{\\colortbl;\\red0\\green0\\blue0;}",
      "{\\*\\generator Test Generator;}",
      "Hello \\b bold\\b0",
      "\\par\\tab tabbed",
      "{\\info{\\title Hidden Title}}",
      "\\par {\\field{\\fldinst HYPERLINK}{\\fldrslt link text}}",
      "}",
    ].join("");
    const result = convertRtfToMarkdown({ bytes: toBytes(rtf) });
    expect(result).toContain("Hello bold");
    expect(result).toContain("\n tabbed");
    expect(result).toContain("link text");
    expect(result).not.toContain("Arial");
    expect(result).not.toContain("Test Generator");
    expect(result).not.toContain("Hidden Title");
  });

  it("decodes escapes, unicode, symbols, and word replacements", () => {
    const rtf =
      "{\\rtf1 \\'e9 \\u8212? \\u-3913? \\{\\} \\\\ \\~ \\_ \\bullet item \\emdash  dash \\endash  en \\ldblquote q\\rdblquote \\lquote a\\rquote \\par\\par\\par end}";
    const result = convertRtfToMarkdown({ bytes: toBytes(rtf) });
    expect(result).toContain("é");
    expect(result).toContain("—");
    expect(result).toContain("{}");
    expect(result).toContain("\\");
    expect(result).toContain("- item");
    expect(result).toContain("— dash");
    expect(result).toContain("– en");
    expect(result).toContain("“q”");
    expect(result).toContain("‘a’");
    expect(result).toContain("end");
    expect(result).not.toContain("\n\n\n");
  });

  it("handles malformed input and empty documents", () => {
    expect(convertRtfToMarkdown({ bytes: toBytes("{\\rtf1}") })).toBe("");
    expect(convertRtfToMarkdown({ bytes: new Uint8Array() })).toBe("");
    expect(
      convertRtfToMarkdown({
        bytes: toBytes("{\\rtf1 \\' \\unknown ignored}"),
      }),
    ).toBe("ignored");
    expect(convertRtfToMarkdown({ bytes: toBytes("plain }}} text") })).toBe(
      "plain  text",
    );
    expect(convertRtfToMarkdown({ bytes: toBytes("{\\rtf1 \\'zz}") })).toBe(
      "zz",
    );
    expect(convertRtfToMarkdown({ bytes: toBytes("{\\rtf1 a}b}") })).toBe("ab");
    expect(convertRtfToMarkdown({ bytes: toBytes("{\\rtf1 a\nb\r\nc}") })).toBe(
      "abc",
    );
  });

  it("skips every destination group", () => {
    const destinations = [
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
    ];
    const body = destinations.map((name) => `{\\${name} [${name}]}`).join("");
    expect(
      convertRtfToMarkdown({ bytes: toBytes(`{\\rtf1 ${body}visible}`) }),
    ).toBe("visible");
  });

  it("maps every control word replacement exactly", () => {
    const cases: readonly [string, string][] = [
      ["par", "\n"],
      ["line", "\n"],
      ["tab", " "],
      ["bullet", "- "],
      ["emdash", "—"],
      ["endash", "–"],
      ["lquote", "‘"],
      ["rquote", "’"],
      ["ldblquote", "“"],
      ["rdblquote", "”"],
    ];
    for (const [word, expected] of cases) {
      const rtf = `{\\rtf1 X\\${word} Y}`;
      expect(convertRtfToMarkdown({ bytes: toBytes(rtf) })).toBe(
        `X${expected}Y`,
      );
    }
  });

  it("decodes unicode, hex, and control delimiters", () => {
    expect(convertRtfToMarkdown({ bytes: toBytes("{\\rtf1 \\u8212?}") })).toBe(
      "—",
    );
    expect(convertRtfToMarkdown({ bytes: toBytes("{\\rtf1 \\u65 X}") })).toBe(
      "AX",
    );
    expect(convertRtfToMarkdown({ bytes: toBytes("{\\rtf1 \\u-3913?}") })).toBe(
      String.fromCharCode(61623),
    );
    expect(convertRtfToMarkdown({ bytes: toBytes("{\\rtf1 \\'E9}") })).toBe(
      "é",
    );
    expect(convertRtfToMarkdown({ bytes: toBytes("{\\rtf1 \\FS24 X}") })).toBe(
      "X",
    );
    expect(convertRtfToMarkdown({ bytes: toBytes("{\\rtf1 \\fs-24 X}") })).toBe(
      "X",
    );
    expect(convertRtfToMarkdown({ bytes: toBytes("{\\rtf1 \\b0 X}") })).toBe(
      "X",
    );
  });

  it("suppresses all content inside ignored destinations", () => {
    const rtf =
      "{\\rtf1 {\\fonttbl \\'41 \\u65? \\~ \\_ literal hidden}visible}";
    expect(convertRtfToMarkdown({ bytes: toBytes(rtf) })).toBe("visible");
  });
});
