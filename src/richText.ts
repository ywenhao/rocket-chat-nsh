import { parse, type Inlines, type Root } from "@rocket.chat/message-parser";
import type {
  RichMarkJSON as Mark,
  RichNodeJSON as Node,
  TextViewInline,
  TextViewBlock,
  TextViewDocument,
} from "nsh/base";
import { reactionGlyph, shortnameToUnicode } from "./reactions";

export function webLink(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^https?:\/\/[^\s]+$/i.test(value)) {
    return;
  }

  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? value : undefined;
  } catch {
    return;
  }
}

export function appLink(raw: unknown) {
  if (
    typeof raw !== "string" ||
    raw.length > 2048 ||
    /[\s\\\p{Cc}\p{Cf}]/u.test(raw) ||
    !/^(?:mailto|sms|geo|xmpp):[^/]/i.test(raw)
  ) {
    return;
  }

  try {
    if (/[\p{Cc}\p{Cf}]/u.test(decodeURIComponent(raw))) {
      return;
    }

    const url = new URL(raw);
    if (url.username || url.password || url.host || url.hash) {
      return;
    }

    if (
      url.protocol === "mailto:" &&
      (!/^[^@?]+@[^@?]+$/.test(url.pathname) ||
        [...url.searchParams.keys()].some(
          (k) => !["subject", "body", "cc", "bcc"].includes(k.toLowerCase()),
        ))
    ) {
      return;
    }

    if (url.protocol === "geo:" && !/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(url.pathname)) {
      return;
    }

    if (url.protocol === "sms:" && !/^\+?[0-9-]+$/.test(url.pathname)) {
      return;
    }

    return raw;
  } catch {
    return;
  }
}

function text(value: string, marks: Mark[] = []): Node[] {
  return value ? [{ type: "text", text: value, marks }] : [];
}

function inline(nodes: Inlines[], marks: Mark[] = []): Node[] {
  return nodes.flatMap((node): Node[] => {
    switch (node.type) {
      case "PLAIN_TEXT":
        return text(node.value, marks);
      case "BOLD":
      case "ITALIC":
      case "STRIKE":
        return inline(node.value, [...marks, { type: node.type.toLowerCase() }]);
      case "INLINE_CODE":
        return text(node.value.value, [{ type: "code" }, ...marks]);
      case "LINK": {
        const { src, label } = node.value;
        const href = webLink(src.value);
        const labels = Array.isArray(label) ? label : [label];
        const bareMailto =
          src.value.toLowerCase().startsWith("mailto:") &&
          labels.length === 1 &&
          labels[0].type === "PLAIN_TEXT" &&
          labels[0].value.toLowerCase() === src.value.slice(7).toLowerCase();
        if (!href && !bareMailto) {
          throw new Error("Unsupported link");
        }

        return inline(labels, href ? [...marks, { type: "link", attrs: { href } }] : marks);
      }

      case "MENTION_USER":
      case "MENTION_CHANNEL":
        return text((node.type === "MENTION_USER" ? "@" : "#") + node.value.value, marks);
      case "EMOJI":
        return text(node.value ? ":" + node.shortCode + ":" : node.unicode, marks);
      default:
        // Preserve unsupported markup as source instead of silently dropping it on edit.
        throw new Error("Unsupported inline");
    }
  });
}

function paragraph(content: Node[]): Node {
  return { type: "paragraph", content };
}

function block(node: Root[number]): Node {
  switch (node.type) {
    case "PARAGRAPH":
    case "BIG_EMOJI":
      return paragraph(inline(node.value));
    case "LINE_BREAK":
      return paragraph([]);
    case "QUOTE":
      return { type: "blockquote", content: joinLines(node.value.map(block)) };
    case "HEADING":
      return { type: "heading", attrs: { level: node.level }, content: inline(node.value) };
    case "CODE":
      return {
        type: "codeBlock",
        attrs: { language: node.language === "none" ? null : (node.language ?? null) },
        content: text(node.value.map((line) => line.value.value).join("\n")),
      };
    case "ORDERED_LIST":
    case "UNORDERED_LIST":
      return {
        type: node.type === "ORDERED_LIST" ? "orderedList" : "bulletList",
        attrs: node.type === "ORDERED_LIST" ? { start: node.value[0]?.number ?? 1 } : undefined,
        content: node.value.map((item) => ({
          type: "listItem",
          content: [paragraph(inline(item.value)), ...(item.nested ?? []).map(block)],
        })),
      };
    default:
      throw new Error("Unsupported block");
  }
}

// A single newline in chat is a soft line break, not a paragraph margin.
function joinLines(blocks: Node[]): Node[] {
  const result: Node[] = [];

  for (const next of blocks) {
    const last = result.at(-1);
    if (last?.type === "paragraph" && next.type === "paragraph") {
      last.content!.push({ type: "hardBreak" }, ...(next.content ?? []));
    } else {
      result.push(next);
    }
  }

  return result;
}

export function messageDocument(source: string): Node {
  try {
    const content = parse(source, { colors: false, emoticons: false }).map(block);
    if (content.length) {
      return { type: "doc", content: joinLines(content) };
    }
  } catch {
    // Malformed or unsupported server content should still be readable and editable.
  }

  return { type: "doc", content: source.split(/\r?\n/).map((line) => paragraph(text(line))) };
}

const markers: Record<string, string> = { bold: "*", italic: "_", strike: "~", code: "`" };

function inlineSource(nodes: Node[]): string {
  return nodes
    .map((node) => {
      if (node.type === "hardBreak") {
        return "\n";
      }

      let value = node.text ?? "";
      const marks = node.marks || [];

      if (!value.trim()) {
        const href = webLink(marks.find((m) => m.type === "link")?.attrs?.href);
        return href && value ? "[" + value + "](" + href + ")" : value;
      }
      // Keep whitespace outside delimiters so Rocket.Chat recognizes the mark.
      const leading = value.slice(0, value.length - value.trimStart().length);
      const trailing = value.slice(value.trimEnd().length);
      value = value.trim();

      // Apply inline code innermost so bold/italic/strike wrap outside backticks.
      if (marks.some((mark) => mark.type === "code")) {
        value = "`" + value + "`";
      }

      for (const mark of marks) {
        if (mark.type === "code") {
          continue;
        }

        const marker = markers[mark.type];
        if (marker) {
          value = marker + value + marker;
        }
      }

      const href = webLink(marks.find((m) => m.type === "link")?.attrs?.href);
      if (href && value !== href) {
        value = "[" + value + "](" + href + ")";
      }

      return leading + value + trailing;
    })
    .join("");
}

export function codeLanguage(language: unknown) {
  if (typeof language !== "string" || !/^[\w.+#-]+$/.test(language) || language === "none") {
    return "";
  }

  // Rocket.Chat's fence parser accepts the aliases, but not '+' or '#'.
  if (language.toLowerCase() === "c++") {
    return "cpp";
  }

  if (language.toLowerCase() === "c#") {
    return "csharp";
  }

  return language;
}

function blockSource(node: Node): string {
  const children = node.content ?? [];

  switch (node.type) {
    case "blockquote":
      return children.map(blockSource).join("\n").replace(/^/gm, "> ");
    case "codeBlock":
      return (
        "```" +
        codeLanguage(node.attrs?.language) +
        "\n" +
        children.map((n) => n.text).join("") +
        "\n```"
      );
    case "orderedList":
    case "bulletList":
      return children
        .map((item, i) => {
          const prefix =
            node.type === "bulletList" ? "- " : Number(node.attrs?.start ?? 1) + i + ". ";
          return prefix + blockSource(item).replaceAll("\n", "\n  ");
        })
        .join("\n");
    case "heading":
      return "#".repeat(Number(node.attrs?.level ?? 1)) + " " + inlineSource(children);
    case "paragraph":
      return inlineSource(children);
    default:
      return children.map(blockSource).join("\n");
  }
}

function hasText(node: Node): boolean {
  return !!node.text?.trim() || !!node.content?.some(hasText);
}

// An empty quote, list, code block or formatted space must not enable Send.
export function messageSource(doc: Node | null): string {
  return doc && hasText(doc) ? blockSource(doc).trim() : "";
}

function wrapMarks(
  span: TextViewInline,
  marks: readonly ("bold" | "italic" | "strike" | { link: string })[],
): TextViewInline {
  let out = span;

  for (let i = marks.length - 1; i >= 0; i--) {
    const mark = marks[i];
    if (typeof mark === "object") {
      out = { type: "link", url: mark.link, content: [out] };
    } else {
      out = {
        type: mark === "bold" ? "strong" : mark === "italic" ? "emphasis" : "strikethrough",
        content: [out],
      };
    }
  }

  return out;
}

// Stop at prose punctuation and allow balanced parentheses in paths and brackets around IPv6 hosts.
const DISPLAY_URL_RE =
  /\b(?:mailto:|sms:|geo:|xmpp:|https?:\/\/)(?:[^\s<>"'`()[\]（）【】《》“”‘’，。；：！？、…]+|\([^()\s<>]*\)|（[^（）\s<>]*）|\[[0-9a-f:.]+\])+/gi;
const APP_SCHEME_RE = /\b(?:geo|mailto|sms|xmpp):/i;
const TRAILING_PUNCT_RE = /[.,;:!?]+$/;
const DISPLAY_CACHE_MAX = 512;
const DISPLAY_CACHE_MAX_LEN = 16384;
const displayCache = new Map<string, TextViewDocument>();

export function trimDisplayCache(maxEntries = 128) {
  const limit = Math.max(0, maxEntries);

  while (displayCache.size > limit) {
    const oldest = displayCache.keys().next().value;
    if (oldest === undefined) {
      break;
    }

    displayCache.delete(oldest);
  }
}

function linkifyDisplayText(value: string): TextViewInline[] {
  const spans: TextViewInline[] = [];
  let offset = 0;
  DISPLAY_URL_RE.lastIndex = 0;

  for (const match of value.matchAll(DISPLAY_URL_RE)) {
    const raw = match[0].replace(TRAILING_PUNCT_RE, "");
    const url = webLink(raw) ?? appLink(raw);
    if (!url) {
      continue;
    }

    if (match.index > offset) {
      spans.push({ type: "text", text: shortnameToUnicode(value.slice(offset, match.index)) });
    }

    spans.push({ type: "link", url, content: [{ type: "text", text: url }] });
    offset = match.index + url.length;
  }

  if (offset < value.length) {
    spans.push({ type: "text", text: shortnameToUnicode(value.slice(offset)) });
  }

  return spans;
}

function displayAstInlines(
  nodes: Inlines[],
  linkBareUrls: boolean,
  marks: readonly ("bold" | "italic" | "strike" | { link: string })[] = [],
): TextViewInline[] {
  const out: TextViewInline[] = [];

  for (const node of nodes) {
    switch (node.type) {
      case "PLAIN_TEXT":
        if (
          linkBareUrls ||
          (node.value.includes(":") &&
            !marks.some((m) => typeof m === "object") &&
            APP_SCHEME_RE.test(node.value))
        ) {
          out.push(...linkifyDisplayText(node.value).map((span) => wrapMarks(span, marks)));
        } else if (node.value) {
          out.push(wrapMarks({ type: "text", text: shortnameToUnicode(node.value) }, marks));
        }

        break;
      case "BOLD":
        out.push(...displayAstInlines(node.value, linkBareUrls, [...marks, "bold"]));
        break;
      case "ITALIC":
        out.push(...displayAstInlines(node.value, linkBareUrls, [...marks, "italic"]));
        break;
      case "STRIKE":
        out.push(...displayAstInlines(node.value, linkBareUrls, [...marks, "strike"]));
        break;
      case "INLINE_CODE":
        out.push(wrapMarks({ type: "code", code: node.value.value }, marks));
        break;
      case "LINK": {
        const { src, label } = node.value;
        const href = webLink(src.value) ?? appLink(src.value);
        const children = Array.isArray(label) ? label : [label];

        if (
          linkBareUrls &&
          children.length === 1 &&
          children[0].type === "PLAIN_TEXT" &&
          children[0].value === src.value &&
          /^https?:\/\//i.test(src.value)
        ) {
          out.push(...linkifyDisplayText(src.value).map((span) => wrapMarks(span, marks)));
        } else {
          out.push(
            ...displayAstInlines(children, false, href ? [...marks, { link: href }] : marks),
          );
        }

        break;
      }

      case "MENTION_USER": {
        const value = node.value.value;
        out.push(
          wrapMarks(
            {
              type: "custom",
              name: "mention",
              attributes: { kind: "user", value },
              text: "@" + value,
            },

            marks,
          ),
        );

        break;
      }

      case "MENTION_CHANNEL": {
        const value = node.value.value;
        out.push(
          wrapMarks(
            {
              type: "custom",
              name: "mention",
              attributes: { kind: "channel", value },
              text: "#" + value,
            },

            marks,
          ),
        );

        break;
      }

      case "EMOJI": {
        const glyph = node.value ? reactionGlyph(":" + node.shortCode + ":") : node.unicode;

        if (node.value && glyph === ":" + node.shortCode + ":") {
          out.push(
            wrapMarks(
              {
                type: "custom",
                name: "emoji",
                text: glyph,
                attributes: { value: node.shortCode },
              },

              marks,
            ),
          );
        } else if (glyph) {
          out.push(wrapMarks({ type: "text", text: glyph }, marks));
        }

        break;
      }

      default:
        throw new Error("Unsupported inline");
    }
  }

  return out;
}

function joinDisplayParagraphs(blocks: TextViewBlock[]): TextViewBlock[] {
  const result: TextViewBlock[] = [];

  for (const next of blocks) {
    const last = result.at(-1);
    if (last?.type === "paragraph" && next.type === "paragraph") {
      last.content.push({ type: "break" }, ...next.content);
    } else {
      result.push(next);
    }
  }

  return result;
}

function displayAstBlock(node: Root[number], linkBareUrls: boolean): TextViewBlock {
  switch (node.type) {
    case "PARAGRAPH":
    case "BIG_EMOJI":
      return { type: "paragraph", content: displayAstInlines(node.value, linkBareUrls) };
    case "LINE_BREAK":
      return { type: "paragraph", content: [] };
    case "QUOTE":
      return {
        type: "blockquote",
        children: joinDisplayParagraphs(
          node.value.map((block) => displayAstBlock(block, linkBareUrls)),
        ),
      };
    case "HEADING":
      return {
        type: "heading",
        level: node.level as 1 | 2 | 3 | 4,
        content: displayAstInlines(node.value, linkBareUrls),
      };
    case "CODE":
      return {
        type: "codeBlock",
        code: node.value.map((line) => line.value.value).join("\n"),
        language: codeLanguage(node.language),
        wrap: !node.value.some((line) => line.value.value.length > 95),
      };
    case "TASKS":
      return {
        type: "list",
        items: node.value.map((item) => ({
          checked: item.status,
          children: [
            { type: "paragraph", content: displayAstInlines(item.value, linkBareUrls) },
            ...((item as { nested?: Root }).nested ?? []).map((block) =>
              displayAstBlock(block, linkBareUrls),
            ),
          ],
        })),
      };
    case "TABLE":
      return {
        type: "table",
        head: node.value.header.map((cell) => ({
          content: displayAstInlines(cell.value, linkBareUrls),
        })),

        rows: node.value.rows.map((row) =>
          row.value.map((cell) => ({ content: displayAstInlines(cell.value, linkBareUrls) })),
        ),
      };
    case "ORDERED_LIST":
    case "UNORDERED_LIST":
      return {
        type: "list",
        ordered: node.type === "ORDERED_LIST",
        start: node.type === "ORDERED_LIST" ? (node.value[0]?.number ?? 1) : 1,
        items: node.value.map((item) => ({
          children: [
            { type: "paragraph", content: displayAstInlines(item.value, linkBareUrls) },
            ...(item.nested ?? []).map((block) => displayAstBlock(block, linkBareUrls)),
          ],
        })),
      };
    default:
      throw new Error("Unsupported block");
  }
}

const documentTaskCache = new WeakMap<TextViewDocument, boolean>();

function blocksHaveTasks(blocks: TextViewBlock[]): boolean {
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];

    if (block.type === "blockquote" && blocksHaveTasks(block.children)) {
      return true;
    }

    if (block.type === "list") {
      for (let j = 0; j < block.items.length; j++) {
        const item = block.items[j];
        if (typeof item.checked === "boolean" || blocksHaveTasks(item.children)) {
          return true;
        }
      }
    }
  }

  return false;
}

export function documentHasTasks(doc: TextViewDocument): boolean {
  const cached = documentTaskCache.get(doc);
  if (cached !== undefined) {
    return cached;
  }

  const found = blocksHaveTasks(doc.blocks);
  documentTaskCache.set(doc, found);
  return found;
}

export function displayMessage(
  source: string,
  { linkBareUrls = false } = {},
): TextViewDocument {
  const cacheable = source.length <= DISPLAY_CACHE_MAX_LEN;
  const cacheKey = cacheable ? (linkBareUrls ? "1:" : "0:") + source : "";

  if (cacheable) {
    const cached = displayCache.get(cacheKey);
    if (cached) {
      displayCache.delete(cacheKey);
      displayCache.set(cacheKey, cached);
      return cached;
    }
  }

  let doc: TextViewDocument | undefined;

  try {
    const blocks = parse(source, { colors: false, emoticons: false }).map((block) =>
      displayAstBlock(block, linkBareUrls),
    );

    if (blocks.length) {
      doc = { blocks: joinDisplayParagraphs(blocks) };
    }
  } catch {
    // Fall back to safe plain-text block conversion for malformed or unsupported AST nodes.
  }

  if (!doc) {
    if (linkBareUrls) {
      doc = {
        blocks: source
          .split(/\r?\n/)
          .map((line) => ({ type: "paragraph", content: linkifyDisplayText(line) })),
      };
    } else {
      doc = {
        blocks: source.split(/\r?\n/).map((line) => ({
          type: "paragraph",
          content: line ? [{ type: "text", text: shortnameToUnicode(line) }] : [],
        })),
      };
    }
  }

  if (cacheable) {
    if (displayCache.size >= DISPLAY_CACHE_MAX) {
      const oldest = displayCache.keys().next().value;
      if (oldest !== undefined) {
        displayCache.delete(oldest);
      }
    }

    displayCache.set(cacheKey, doc);
  }

  return doc;
}

export function taskUpdate(source: string, index: number, checked: boolean) {
  if (!Number.isSafeInteger(index) || index < 0) {
    return;
  }

  function taskStates(input: string) {
    const states: boolean[] = [];

    function read(blocks: TextViewBlock[]) {
      for (const block of blocks) {
        if (block.type === "blockquote") {
          read(block.children);
        }

        if (block.type === "list") {
          for (const item of block.items) {
            if (typeof item.checked === "boolean") {
              states.push(item.checked);
            }

            read(item.children);
          }
        }
      }
    }

    read(displayMessage(input).blocks);
    return states;
  }

  const states = taskStates(source);

  if (states[index] === undefined || states[index] === checked) {
    return;
  }

  let inCode = false;
  let count = 0;
  const updated = source.replace(/^([^\r\n]*)/gm, (line) => {
    if (/^\s*(?:>\s*)*```/.test(line)) {
      inCode = !inCode;
      return line;
    }

    if (inCode) {
      return line;
    }

    return line.replace(/^(\s*(?:>\s*)*-\s+\[)[ x](\])/, (full, left, right) =>
      count++ === index ? left + (checked ? "x" : " ") + right : full,
    );
  });

  if (count !== states.length || updated === source) {
    return;
  }

  const after = taskStates(updated);

  if (
    after.length !== states.length ||
    after.some((v, i) => v !== (i === index ? checked : states[i]))
  ) {
    return;
  }

  return updated;
}
