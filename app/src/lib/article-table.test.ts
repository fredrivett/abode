import { compiler } from "markdown-to-jsx";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { extractReadableSignals } from "./readable-signals";

const PROSE = `<p>${"Some sustained prose, with commas, in it. ".repeat(20)}</p>`;

/** Captures a page holding `table`, then renders it as the reader does. */
function captureAndRender(table: string): HTMLTableElement {
  const { articleContent } = extractReadableSignals(
    `<body><article>${PROSE}${table}${PROSE}</article></body>`,
    "https://example.com/post",
  );
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(compiler(articleContent ?? ""));
  const rendered = container.querySelector("table");
  if (!rendered) throw new Error(`No table in: ${articleContent}`);
  // The article carries on after the table
  expect(rendered.nextElementSibling?.textContent).toContain("sustained prose");
  return rendered;
}

const cellTexts = (table: HTMLTableElement) =>
  Array.from(table.rows, (row) =>
    Array.from(row.cells, (cell) => cell.textContent),
  );

describe("article tables", () => {
  it("keeps rows, merged cells, links and formatting", () => {
    const table = captureAndRender(
      `<table class="x" onclick="go()"><thead><tr><th>Device</th><th colspan="2">Latency</th></tr></thead>
       <tbody><tr><th scope="row"><a href="/apple">Apple 2e</a></th><td><strong>30</strong> <em>ms</em></td><td>1983</td></tr></tbody></table>`,
    );
    expect(cellTexts(table)).toEqual([
      ["Device", "Latency"],
      ["Apple 2e", "30 ms", "1983"],
    ]);
    expect(table.rows[0].cells[1].colSpan).toBe(2);
    expect(table.querySelector("a")?.getAttribute("href")).toBe(
      "https://example.com/apple",
    );
    expect(table.querySelector("strong")?.textContent?.trim()).toBe("30");
    expect(table.getAttributeNames()).toEqual([]);
  });

  it("counts the words of each cell separately", () => {
    const wordCountWith = (table: string) =>
      extractReadableSignals(
        `<body><article>${PROSE}${table}${PROSE}</article></body>`,
        "https://example.com/post",
      ).wordCount;
    const table =
      '<table><tr><th>Boat</th><th>Home port</th></tr><tr><td><a href="/x">Grey</a> <b>Lady</b></td><td>Rye</td></tr></table>';
    expect(wordCountWith(table) - wordCountWith("")).toBe(6);
  });

  it("shows cell text that looks like markdown as written", () => {
    const texts = [
      "__init__",
      "*a* and `b`",
      "[x](y)",
      "# 1",
      "1. first",
      "9.8 m",
      "- 5",
      "a | b",
      "<b> & co",
    ];
    const cells = texts.map(
      (text) =>
        `<tr><td title="1 > 0">${text.replace("&", "&amp;").replace("<", "&lt;")}</td><td><code>**x**</code></td></tr>`,
    );
    const table = captureAndRender(
      `<table><tr><th>Text</th><th>Code</th></tr>${cells.join("")}</table>`,
    );
    expect(cellTexts(table).slice(1)).toEqual(
      texts.map((text) => [text, "**x**"]),
    );
    expect(table.querySelector("td :not(code)")).toBeNull();
  });

  it("reduces embeds and unknown elements to their text", () => {
    const table = captureAndRender(
      `<table><tr><th>Clip</th><th>N</th></tr>
       <tr><td>a <video src="https://media.example/x.mp4"></video><iframe src="https://www.youtube.com/embed/x"></iframe><my-tag>b</my-tag></td><td>1<audio src="https://media.example/x.mp3"></audio></td></tr></table>`,
    );
    expect(cellTexts(table)[1]).toEqual(["a b", "1"]);
    expect(table.querySelector("td *")).toBeNull();
  });

  it("keeps code with blank lines inside its cell", () => {
    const table = captureAndRender(
      "<table><tr><th>Example</th><th>N</th></tr><tr><td><pre><code><span>def</span> <span>a</span>:\n\n  <span>b</span></code></pre></td><td>1</td></tr></table>",
    );
    expect(cellTexts(table)[1]).toEqual(["def a:\n\n  b", "1"]);
  });
});
