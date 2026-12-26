import type JSZip from "jszip";
import { SaxesParser } from "saxes";
import { escape } from "./documentPreviewXml";
import { isCompoundOfficeFile } from "./officeEncryptedStreams";
import { previewUnlock } from "./previewUnlock";
import { boundedArchive } from "./officeArchive";
import { PREVIEW_PAGE_ROWS } from "./largeTextProtocol";
import {
  OFFICE_PREVIEW_MAX_COLUMNS,
  OFFICE_PREVIEW_MAX_ROWS,
  type OfficeWorkerRequest,
  type OfficeWorkerResult,
} from "./officePreviewProtocol";
import type { openEpub } from "./epubPreview";
import type { ParsedOdsWorkbook } from "./extendedDocumentPreview";
import { PreviewError, previewFailure } from "./previewFailure";

const OPENXML_MAX_RENDERED_BYTES = 16 * 1024 * 1024;
const OPENXML_MAX_CELL_BYTES = 16 * 1024 * 1024;
const SIGNED_NUMBER_DISPLAY = /^[-+][\d\s.,%\p{Sc}]+(?:e[-+]\d+)?$/iu;

let epub: Awaited<ReturnType<typeof openEpub>> | undefined;
let pendingEpubPage: number | undefined;
let renderingEpub = false;
let epubAssets: string[] = [];
let workbook: ParsedOdsWorkbook["sheets"] = [];

function reply(result: OfficeWorkerResult) {
  self.postMessage(result, { transfer: "bytes" in result ? [result.bytes] : [] });
}

function toTsvCell(value: string, isSignedNumber: boolean): string {
  const safe = !isSignedNumber && /^[=+\-@]/.test(value) ? `'${value}` : value;
  return /[\t\n\r"]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function rowsToTsv(
  rows: readonly (readonly string[])[],
  signedNumberColumns: Partial<Record<number, number[]>>,
): string {
  return rows
    .map((row, rowIndex) => {
      const signed = signedNumberColumns[rowIndex];
      return row
        .map((cell, colIndex) => toTsvCell(cell, signed?.includes(colIndex) ?? false))
        .join("\t");
    })
    .join("\n");
}

function openXmlParser() {
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => {
    throw new PreviewError({ code: "office-xml-declarations" });
  });
  return parser;
}

function attrValue(
  tag: {
    readonly attributes: Record<string, { readonly local: string; readonly value: string }>;
  },
  local: string,
): string | undefined {
  if (Object.hasOwn(tag.attributes, local)) return tag.attributes[local]?.value;
  for (const attr of Object.values(tag.attributes)) {
    if (attr.local === local) return attr.value;
  }
  return undefined;
}

function wrapInlineMarks(
  escapedText: string,
  marks: {
    bold: boolean;
    italic: boolean;
    underline: boolean;
    strike: boolean;
    script: "sup" | "sub" | null;
  },
): string {
  if (!escapedText) return "";
  let out = escapedText;
  if (marks.script) out = `<${marks.script}>${out}</${marks.script}>`;
  if (marks.strike) out = `<s>${out}</s>`;
  if (marks.underline) out = `<u>${out}</u>`;
  if (marks.italic) out = `<em>${out}</em>`;
  if (marks.bold) out = `<strong>${out}</strong>`;
  return out;
}

function docxHeadingTag(style: string): string {
  const heading = /^heading\s*([1-6])$/i.exec(style.trim());
  if (heading) return `h${heading[1]}`;
  if (/^title$/i.test(style.trim())) return "h1";
  if (/^subtitle$/i.test(style.trim())) return "h2";
  return "p";
}

function parseDocxDocumentXml(
  xml: string,
  state: { bytes: number },
): { html: string; hasBody: boolean } {
  const parser = openXmlParser();
  const stack: string[] = [];
  let inBody = false;
  let hasBody = false;
  let skipDepth = 0;
  let inList = false;
  const paragraphs: {
    style: string;
    isListItem: boolean;
    html: string;
    run: {
      bold: boolean;
      italic: boolean;
      underline: boolean;
      strike: boolean;
      script: "sup" | "sub" | null;
      inText: boolean;
      text: string;
    } | null;
  }[] = [];
  const tables: {
    html: string;
    inList: boolean;
    cell: { html: string; colspan: number; inList: boolean } | null;
  }[] = [];

  let bodyHtml = "";
  const append = (chunk: string) => {
    state.bytes += chunk.length;
    if (state.bytes > OPENXML_MAX_RENDERED_BYTES) {
      throw new PreviewError({ code: "rendered-too-large" });
    }
    const activeCell = tables.at(-1)?.cell;
    if (activeCell) activeCell.html += chunk;
    else bodyHtml += chunk;
  };

  const closeListIfOpen = () => {
    const activeCell = tables.at(-1)?.cell;
    if (activeCell) {
      if (activeCell.inList) {
        append("</ul>");
        activeCell.inList = false;
      }
      return;
    }
    if (inList) {
      append("</ul>");
      inList = false;
    }
  };

  const flushRun = () => {
    const paragraph = paragraphs.at(-1);
    const run = paragraph?.run;
    if (!run || !paragraph) return;
    paragraph.html += wrapInlineMarks(escape(run.text), run);
    run.text = "";
  };

  parser.on("opentag", (tag) => {
    stack.push(tag.local);
    if (stack.length > 64) throw new PreviewError({ code: "word-xml-nesting" });
    if (skipDepth > 0) {
      skipDepth++;
      return;
    }
    if (tag.local === "body" && stack.length === 2) {
      inBody = true;
      hasBody = true;
      return;
    }
    if (!inBody) return;
    if (
      tag.local === "del" ||
      tag.local === "delText" ||
      tag.local === "instrText" ||
      tag.local === "fldData" ||
      tag.local === "Fallback" ||
      tag.local === "pict" ||
      tag.local === "sectPr"
    ) {
      skipDepth = 1;
      return;
    }
    if (tag.local === "tbl") {
      closeListIfOpen();
      tables.push({ html: "<table>", inList: false, cell: null });
      return;
    }
    const activeTable = tables.at(-1);
    if (activeTable && tag.local === "tr") {
      activeTable.html += "<tr>";
      return;
    }
    if (activeTable && tag.local === "tc") {
      activeTable.cell = { html: "", colspan: 1, inList: false };
      return;
    }
    if (activeTable?.cell && tag.local === "gridSpan") {
      const span = Number(attrValue(tag, "val"));
      if (Number.isSafeInteger(span) && span > 1) {
        activeTable.cell.colspan = Math.min(span, 50);
      }
      return;
    }
    if (tag.local === "p") {
      paragraphs.push({ style: "", isListItem: false, html: "", run: null });
      return;
    }
    const paragraph = paragraphs.at(-1);
    if (paragraph) {
      if (tag.local === "pStyle") {
        paragraph.style = attrValue(tag, "val") ?? "";
      } else if (tag.local === "numPr") {
        paragraph.isListItem = true;
      } else if (tag.local === "r") {
        paragraph.run = {
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          script: null,
          inText: false,
          text: "",
        };
      } else if (paragraph.run) {
        const run = paragraph.run;
        if (tag.local === "b") {
          const val = attrValue(tag, "val");
          run.bold = val !== "0" && val !== "false";
        } else if (tag.local === "i") {
          const val = attrValue(tag, "val");
          run.italic = val !== "0" && val !== "false";
        } else if (tag.local === "u") {
          run.underline = (attrValue(tag, "val") ?? "single") !== "none";
        } else if (tag.local === "strike" || tag.local === "dstrike") {
          const val = attrValue(tag, "val");
          run.strike = val !== "0" && val !== "false";
        } else if (tag.local === "vertAlign") {
          const val = attrValue(tag, "val");
          run.script = val === "superscript" ? "sup" : val === "subscript" ? "sub" : null;
        } else if (tag.local === "t") {
          run.inText = true;
        } else if (tag.local === "tab") {
          flushRun();
          paragraph.html += "&#9;";
        } else if (tag.local === "br" || tag.local === "cr") {
          flushRun();
          if (tag.local === "br" && attrValue(tag, "type") === "page" && !activeTable) {
            paragraph.html += "<hr>";
          } else {
            paragraph.html += "<br>";
          }
        }
      }
    }
  });

  const onText = (chunk: string) => {
    const run = paragraphs.at(-1)?.run;
    if (skipDepth === 0 && run?.inText) run.text += chunk;
  };
  parser.on("text", onText);
  parser.on("cdata", onText);

  parser.on("closetag", (tag) => {
    if (skipDepth > 0) {
      skipDepth--;
      stack.pop();
      return;
    }
    if (inBody) {
      const paragraph = paragraphs.at(-1);
      const run = paragraph?.run;
      if (tag.local === "t" && run) {
        flushRun();
        run.inText = false;
      } else if (tag.local === "r" && paragraph?.run) {
        flushRun();
        paragraph.run = null;
      } else if (tag.local === "p" && paragraph) {
        paragraphs.pop();
        const activeCell = tables.at(-1)?.cell;
        if (paragraph.isListItem) {
          if (activeCell) {
            if (!activeCell.inList) {
              append("<ul>");
              activeCell.inList = true;
            }
          } else if (!inList) {
            append("<ul>");
            inList = true;
          }
          append(`<li>${paragraph.html}</li>`);
        } else {
          closeListIfOpen();
          const htmlTag = docxHeadingTag(paragraph.style);
          append(`<${htmlTag}>${paragraph.html}</${htmlTag}>`);
        }
      } else if (tag.local === "tc" && tables.at(-1)?.cell) {
        closeListIfOpen();
        const table = tables.at(-1)!;
        const cell = table.cell!;
        table.cell = null;
        const attrs = cell.colspan > 1 ? ` colspan="${cell.colspan}"` : "";
        table.html += `<td${attrs}>${cell.html}</td>`;
        state.bytes += 16;
        if (state.bytes > OPENXML_MAX_RENDERED_BYTES) {
          throw new PreviewError({ code: "rendered-too-large" });
        }
      } else if (tag.local === "tr" && tables.at(-1)) {
        tables.at(-1)!.html += "</tr>";
      } else if (tag.local === "tbl" && tables.length > 0) {
        const table = tables.pop()!;
        table.html += "</table>";
        append(table.html);
      } else if (tag.local === "body" && stack.length === 2) {
        closeListIfOpen();
        inBody = false;
      }
    }
    stack.pop();
  });

  parser.write(xml).close();
  return { html: bodyHtml, hasBody };
}

async function parseDocx(
  archive: JSZip,
  documents?: readonly string[],
): Promise<Extract<OfficeWorkerResult, { type: "document" }>> {
  const parts = documents?.length
    ? documents
    : [await archive.file("word/document.xml")?.async("string")];
  if (!parts[0]) throw new PreviewError({ code: "office-not-open-xml" });
  const state = { bytes: 0 };
  let html = "";
  let hasBody = false;
  for (const part of parts) {
    if (!part) continue;
    const parsed = parseDocxDocumentXml(part, state);
    hasBody ||= parsed.hasBody;
    html += parsed.html;
  }
  if (!hasBody) throw new PreviewError({ code: "word-no-body" });
  return {
    type: "document",
    navigation: "page",
    pages: [{ title: undefined, html }],
  };
}

function parsePptxSlideXml(
  xml: string,
  state: { bytes: number },
): { title: string | undefined; html: string } {
  const parser = openXmlParser();
  const stack: string[] = [];
  let inShape = false;
  let isTitleShape = false;
  let slideTitle: string | undefined;
  let inList = false;
  let html = "";
  let paragraph: {
    isBullet: boolean;
    html: string;
    plain: string;
  } | null = null;
  let run: {
    bold: boolean;
    italic: boolean;
    underline: boolean;
    strike: boolean;
    script: "sup" | "sub" | null;
    inText: boolean;
    text: string;
  } | null = null;
  const tables: {
    html: string;
    cell: { html: string; inList: boolean } | null;
  }[] = [];

  const append = (chunk: string) => {
    state.bytes += chunk.length;
    if (state.bytes > OPENXML_MAX_RENDERED_BYTES) {
      throw new PreviewError({ code: "rendered-too-large" });
    }
    const activeCell = tables.at(-1)?.cell;
    if (activeCell) activeCell.html += chunk;
    else html += chunk;
  };

  const closeListIfOpen = () => {
    const activeCell = tables.at(-1)?.cell;
    if (activeCell) {
      if (activeCell.inList) {
        append("</ul>");
        activeCell.inList = false;
      }
      return;
    }
    if (inList) {
      append("</ul>");
      inList = false;
    }
  };

  const flushRun = () => {
    if (!run || !paragraph) return;
    paragraph.plain += run.text;
    paragraph.html += wrapInlineMarks(escape(run.text), run);
    run.text = "";
  };

  parser.on("opentag", (tag) => {
    stack.push(tag.local);
    if (stack.length > 64) throw new PreviewError({ code: "xml-too-deep" });
    if (tag.local === "sp") {
      inShape = true;
      isTitleShape = false;
    } else if (inShape && tag.local === "ph") {
      const type = attrValue(tag, "type");
      if (type === "title" || type === "ctrTitle") isTitleShape = true;
    } else if (tag.local === "tbl") {
      closeListIfOpen();
      tables.push({ html: "<table>", cell: null });
    } else if (tables.at(-1) && tag.local === "tr") {
      tables.at(-1)!.html += "<tr>";
    } else if (tables.at(-1) && tag.local === "tc") {
      tables.at(-1)!.cell = { html: "", inList: false };
    } else if (tag.local === "p") {
      paragraph = { isBullet: false, html: "", plain: "" };
    } else if (paragraph) {
      if (tag.local === "buChar" || tag.local === "buAutoNum") {
        paragraph.isBullet = true;
      } else if (tag.local === "buNone") {
        paragraph.isBullet = false;
      } else if (tag.local === "r") {
        run = {
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          script: null,
          inText: false,
          text: "",
        };
      } else if (run) {
        if (tag.local === "rPr") {
          run.bold = attrValue(tag, "b") === "1";
          run.italic = attrValue(tag, "i") === "1";
          const u = attrValue(tag, "u");
          run.underline = !!u && u !== "none";
          const strike = attrValue(tag, "strike");
          run.strike = !!strike && strike !== "noStrike";
          const baseline = Number(attrValue(tag, "baseline"));
          if (Number.isFinite(baseline) && baseline !== 0) {
            run.script = baseline > 0 ? "sup" : "sub";
          }
        } else if (tag.local === "t") {
          run.inText = true;
        } else if (tag.local === "br") {
          flushRun();
          paragraph.plain += "\n";
          paragraph.html += "<br>";
        }
      }
    }
  });

  const onText = (chunk: string) => {
    if (run?.inText) run.text += chunk;
  };
  parser.on("text", onText);
  parser.on("cdata", onText);

  parser.on("closetag", (tag) => {
    if (tag.local === "t" && run) {
      flushRun();
      run.inText = false;
    } else if (tag.local === "r" && run) {
      flushRun();
      run = null;
    } else if (tag.local === "p" && paragraph) {
      const trimmed = paragraph.plain.trim();
      if (isTitleShape && !slideTitle && trimmed) {
        slideTitle = trimmed.slice(0, 120);
      }
      const activeCell = tables.at(-1)?.cell;
      if (paragraph.html || activeCell) {
        if (paragraph.isBullet) {
          if (activeCell) {
            if (!activeCell.inList) {
              append("<ul>");
              activeCell.inList = true;
            }
          } else if (!inList) {
            append("<ul>");
            inList = true;
          }
          append(`<li>${paragraph.html}</li>`);
        } else {
          closeListIfOpen();
          const htmlTag = isTitleShape && !activeCell ? "h2" : "p";
          append(`<${htmlTag}>${paragraph.html}</${htmlTag}>`);
        }
      }
      paragraph = null;
    } else if (tag.local === "tc" && tables.at(-1)?.cell) {
      closeListIfOpen();
      const table = tables.at(-1)!;
      const cell = table.cell!;
      table.cell = null;
      table.html += `<td>${cell.html}</td>`;
    } else if (tag.local === "tr" && tables.at(-1)) {
      tables.at(-1)!.html += "</tr>";
    } else if (tag.local === "tbl" && tables.length > 0) {
      const table = tables.pop()!;
      table.html += "</table>";
      append(table.html);
    } else if (tag.local === "sp") {
      closeListIfOpen();
      inShape = false;
      isTitleShape = false;
    }
    stack.pop();
  });

  parser.write(xml).close();
  closeListIfOpen();
  return { title: slideTitle, html };
}

async function parsePptx(
  archive: JSZip,
): Promise<Extract<OfficeWorkerResult, { type: "document" }>> {
  if (!archive.file("ppt/presentation.xml"))
    throw new PreviewError({ code: "office-not-open-xml" });
  const slides = Object.values(archive.files)
    .filter((entry) => !entry.dir)
    .map((entry) => ({ entry, match: /^ppt\/slides\/slide(\d+)\.xml$/i.exec(entry.name) }))
    .filter(
      (item): item is { entry: JSZip.JSZipObject; match: RegExpExecArray } => item.match !== null,
    )
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]));
  if (slides.length === 0 || slides.length > 500) {
    throw new PreviewError({ code: "odf-page-count" });
  }
  const state = { bytes: 0 };
  const pages: { title: string | undefined; html: string }[] = [];
  for (const { entry } of slides) {
    const xml = await entry.async("string");
    pages.push(parsePptxSlideXml(xml, state));
  }
  return { type: "document", navigation: "slide", pages };
}

function parseCellCoordinates(ref: string): { row: number; col: number } {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/i.exec(ref);
  if (!match) throw new PreviewError({ code: "workbook-cell-coordinates" });
  let col = 0;
  for (const letter of match[1]!.toUpperCase()) {
    col = col * 26 + letter.charCodeAt(0) - 64;
  }
  const row = Number(match[2]);
  if (col > 16384 || row > 1048576) {
    throw new PreviewError({ code: "workbook-dimensions" });
  }
  return { row: row - 1, col: col - 1 };
}

async function parseXlsx(archive: JSZip): Promise<ParsedOdsWorkbook> {
  const workbookXml = await archive.file("xl/workbook.xml")?.async("string");
  if (!workbookXml) throw new PreviewError({ code: "office-not-open-xml" });

  const relPaths = new Map<string, string>();
  const otherSheets = new Set<string>();
  let sharedStringsPath = "xl/sharedStrings.xml";
  const relsXml = await archive.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (relsXml) {
    const relParser = openXmlParser();
    relParser.on("opentag", (tag) => {
      if (tag.local !== "Relationship") return;
      const type = attrValue(tag, "Type") ?? "";
      const target = attrValue(tag, "Target") ?? "";
      const segments = target.startsWith("/") ? [] : ["xl"];
      for (const segment of target.split("/")) {
        if (segment === "..") segments.pop();
        else if (segment && segment !== ".") segments.push(segment);
      }
      const external = (attrValue(tag, "TargetMode") ?? "").toLowerCase() === "external";
      const path = external && type.endsWith("/worksheet") ? "" : segments.join("/");
      const id = attrValue(tag, "Id") ?? "";
      if (type.endsWith("/worksheet")) relPaths.set(id, path);
      else if (/\/(?:chartsheet|dialogsheet|xlMacrosheet|xlIntlMacrosheet)$/.test(type)) {
        otherSheets.add(id);
      }
      if (type.endsWith("/sharedStrings") && path) sharedStringsPath = path;
    });
    relParser.write(relsXml).close();
  }

  const sheetEntries: { name: string | undefined; path: string }[] = [];
  const wbParser = openXmlParser();
  wbParser.on("opentag", (tag) => {
    if (tag.local !== "sheet") return;
    const id = tag.attributes["r:id"]?.value ?? attrValue(tag, "id") ?? "";
    if (otherSheets.has(id)) return;
    const path = relPaths.get(id);
    if (!path || sheetEntries.length >= 100) {
      throw new PreviewError({ code: "workbook-sheet-count" });
    }
    const name = attrValue(tag, "name")?.trim();
    sheetEntries.push({ name: name || undefined, path });
  });
  wbParser.write(workbookXml).close();
  if (sheetEntries.length === 0) throw new PreviewError({ code: "workbook-sheet-count" });

  const sharedStrings: string[] = [];
  const sharedXml = await archive.file(sharedStringsPath)?.async("string");
  if (sharedXml) {
    const ssParser = openXmlParser();
    let current = "";
    let inText = false;
    let inPhonetic = false;
    ssParser.on("opentag", (tag) => {
      if (tag.local === "si") current = "";
      else if (tag.local === "rPh") inPhonetic = true;
      else if (tag.local === "t" && !inPhonetic) inText = true;
    });
    const onSharedText = (chunk: string) => {
      if (inText) current += chunk;
    };
    ssParser.on("text", onSharedText);
    ssParser.on("cdata", onSharedText);
    ssParser.on("closetag", (tag) => {
      if (tag.local === "t") inText = false;
      else if (tag.local === "rPh") inPhonetic = false;
      else if (tag.local === "si") sharedStrings.push(current);
    });
    ssParser.write(sharedXml).close();
  }

  let totalCellBytes = 0;
  const parsedSheets: ParsedOdsWorkbook["sheets"][number][] = [];

  for (const sheetMeta of sheetEntries) {
    const sheetXml = await archive.file(sheetMeta.path)?.async("string");
    if (!sheetXml) throw new PreviewError({ code: "workbook-missing-sheet" });
    const parser = openXmlParser();
    const rows: string[][] = [];
    const signedNumberColumns: Record<number, number[]> = {};
    let maxCol = 0;
    let truncated = false;
    let depth = 0;
    let currentRow = -1;
    let currentCol = -1;
    let cell: {
      row: number;
      col: number;
      type: string | undefined;
      inValue: boolean;
      inInlineText: boolean;
      inFormula: boolean;
      value: string;
      inlineText: string;
    } | null = null;

    parser.on("opentag", (tag) => {
      depth++;
      if (depth > 64) throw new PreviewError({ code: "workbook-xml-nesting" });
      if (depth === 3 && tag.local === "row") {
        const r = attrValue(tag, "r");
        currentRow = r === undefined ? currentRow + 1 : Number(r) - 1;
        currentCol = -1;
        if (currentRow >= OFFICE_PREVIEW_MAX_ROWS) truncated = true;
      } else if (depth === 4 && tag.local === "c") {
        const ref = attrValue(tag, "r");
        const coords = ref
          ? parseCellCoordinates(ref)
          : { row: Math.max(0, currentRow), col: currentCol + 1 };
        currentCol = coords.col;
        cell = {
          row: coords.row,
          col: coords.col,
          type: attrValue(tag, "t"),
          inValue: false,
          inInlineText: false,
          inFormula: false,
          value: "",
          inlineText: "",
        };
      } else if (cell) {
        if (tag.local === "f") cell.inFormula = true;
        else if (tag.local === "v" && !cell.inFormula) cell.inValue = true;
        else if (tag.local === "t" && !cell.inFormula) cell.inInlineText = true;
      }
    });

    const onCellText = (chunk: string) => {
      if (!cell) return;
      if (cell.inValue) cell.value += chunk;
      else if (cell.inInlineText) cell.inlineText += chunk;
    };
    parser.on("text", onCellText);
    parser.on("cdata", onCellText);

    parser.on("closetag", (tag) => {
      if (cell) {
        if (tag.local === "f") cell.inFormula = false;
        else if (tag.local === "v") cell.inValue = false;
        else if (tag.local === "t") cell.inInlineText = false;
        else if (depth === 4 && tag.local === "c") {
          if (cell.row >= OFFICE_PREVIEW_MAX_ROWS || cell.col >= OFFICE_PREVIEW_MAX_COLUMNS) {
            truncated = true;
          } else {
            let textValue = "";
            if (cell.type === "s") {
              textValue = sharedStrings[Number(cell.value)] ?? "";
            } else if (cell.type === "inlineStr") {
              textValue = cell.inlineText;
            } else if (cell.type === "b") {
              textValue = cell.value === "1" ? "TRUE" : cell.value === "0" ? "FALSE" : cell.value;
            } else {
              textValue = cell.value;
            }
            if (textValue !== "") {
              totalCellBytes += textValue.length;
              if (totalCellBytes > OPENXML_MAX_CELL_BYTES) {
                throw new PreviewError({ code: "ods-too-much-text" });
              }
              while (rows.length <= cell.row) rows.push([]);
              const targetRow = rows[cell.row]!;
              while (targetRow.length < cell.col) targetRow.push("");
              targetRow[cell.col] = textValue;
              maxCol = Math.max(maxCol, cell.col + 1);
              if (
                (cell.type === undefined || cell.type === "n") &&
                SIGNED_NUMBER_DISPLAY.test(textValue)
              ) {
                const signed = (signedNumberColumns[cell.row] ??= []);
                signed.push(cell.col);
              }
            }
          }
          cell = null;
        }
      }
      depth--;
    });

    parser.write(sheetXml).close();
    for (const row of rows) {
      while (row.at(-1) === "") row.pop();
    }
    while (rows.length > 0 && rows.at(-1)!.length === 0) rows.pop();

    parsedSheets.push({
      name: sheetMeta.name,
      rows,
      signedNumberColumns,
      rowCount: rows.length,
      columns: rows.length ? maxCol : 0,
      truncated,
      rowIndexes: undefined,
      columnIndexes: undefined,
    });
  }

  return { type: "ods", sheets: parsedSheets };
}

async function handle(input: Exclude<OfficeWorkerRequest, { type: "unlock" }>, password?: string) {
  if (input.type === "epub-page") {
    const book = epub;
    if (!book) throw new PreviewError({ code: "epub-no-chapters" });
    pendingEpubPage = input.index;
    if (renderingEpub) return;
    renderingEpub = true;
    try {
      while (pendingEpubPage !== undefined) {
        const index = pendingEpubPage;
        pendingEpubPage = undefined;
        const result = await book
          .page(index)
          .catch((cause: unknown) => previewFailure(cause, "parse-failed"));
        if (pendingEpubPage !== undefined && pendingEpubPage !== index) {
          if ("assets" in result) for (const url of result.assets) URL.revokeObjectURL(url);
          continue;
        }
        for (const url of epubAssets) URL.revokeObjectURL(url);
        if ("assets" in result) {
          const { assets, ...page } = result;
          epubAssets = assets;
          reply({ type: "epub-page", index, result: page });
        } else {
          epubAssets = [];
          reply({ type: "epub-page", index, result });
        }
        pendingEpubPage = undefined;
      }
    } finally {
      renderingEpub = false;
    }
    return;
  }
  if (input.type === "sheet-page" || input.type === "sheet-copy") {
    const sheet = workbook[input.sheet];
    if (!sheet) throw new PreviewError({ code: "sheet-unavailable" });
    if (input.type === "sheet-copy") {
      reply({
        type: "sheet-copy",
        sheet: input.sheet,
        text: rowsToTsv(sheet.rows, sheet.signedNumberColumns),
      });
      return;
    }
    reply({
      type: "sheet-page",
      sheet: input.sheet,
      index: input.index,
      rows: sheet.rows.slice(
        input.index * PREVIEW_PAGE_ROWS,
        (input.index + 1) * PREVIEW_PAGE_ROWS,
      ),
    });
    return;
  }
  if (input.kind === "docx" || input.kind === "xlsx" || input.kind === "pptx") {
    const bytes = isCompoundOfficeFile(input.bytes)
      ? (await import("./officeEncryption")).decryptOffice(input.bytes, password)
      : input.bytes;
    const { archive, word } = await boundedArchive(
      { type: "open", kind: input.kind, bytes },
      password,
    );
    if (input.kind === "docx") {
      reply(await parseDocx(archive, word?.documents));
      return;
    }
    if (input.kind === "pptx") {
      reply(await parsePptx(archive));
      return;
    }
    const result = await parseXlsx(archive);
    workbook = result.sheets;
    reply({
      ...result,
      sheets: result.sheets.map(({ signedNumberColumns: _signedNumberColumns, ...sheet }) => ({
        ...sheet,
        rows: sheet.rows.slice(0, PREVIEW_PAGE_ROWS),
      })),
    });
    return;
  }
  if (input.kind === "epub") {
    const { openEpub } = await import("./epubPreview");
    const { archive } = await boundedArchive(input, password);
    const { page, ...book } = await openEpub(archive);
    epub = { page, ...book };
    reply({ type: "epub", ...book });
    return;
  }
  const { openDocument, openNotebook, openRtf } = await import("./extendedDocumentPreview");
  if (input.kind === "ipynb" || input.kind === "rtf") {
    reply(input.kind === "ipynb" ? openNotebook(input.bytes) : openRtf(input.bytes));
    return;
  }
  const { archive } = await boundedArchive(input, password);
  const { unlockOpenDocument } = await import("./openDocumentEncryption");
  await unlockOpenDocument(archive, password);
  const result = await openDocument(archive, input.kind);
  if (result.type === "ods") {
    workbook = result.sheets;
    reply({
      ...result,
      sheets: result.sheets.map(({ signedNumberColumns: _signedNumberColumns, ...sheet }) => ({
        ...sheet,
        rows: sheet.rows.slice(0, PREVIEW_PAGE_ROWS),
      })),
    });
  } else reply(result);
}

const receive = previewUnlock(handle, reply, "parse-failed");
self.addEventListener("message", (event: MessageEvent<OfficeWorkerRequest>) => {
  void receive(event.data);
});
