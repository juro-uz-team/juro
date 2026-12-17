import { strToU8, unzipSync, zipSync } from "fflate";
import { verifyArchiveBytes } from "../document-analysis/archive-inspector";
import { cleanImage } from "./image";

const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const localPath = /(?:file\s*:|\b[a-z]:[\\/]|\\\\[^\\]|\/(?:Users|home|Volumes|private|mnt)\/)/i;
const metadata = /^(?:docProps\/|customXml\/|word\/(?:comments[^/]*|people|authors|userNames|person)\.xml$)/i;
const hidden = /^(?:commentRangeStart|commentRangeEnd|commentReference|annotationRef|delText|delInstrText|trackRevisions|revisionView|rsids?|docVars|docId|attachedTemplate|mailMerge|dataBinding|customXmlPr|saveThroughXslt|smartTagType|personal|personalCompose|personalReply|recipientData|conflictDel|numberingChange|cellIns|cellMerge|.*PrChange|tblGridChange|sectPrChange|(?:customXml\w+|moveFrom|moveTo)Range(?:Start|End))$/;
const decoder = new TextDecoder("utf-8", { fatal: true });

function parse(data: Uint8Array) {
  if (!data || data.length > 12_000_000) throw new Error("XML size");
  const xml = decoder.decode(data);
  if (/<!DOCTYPE|<\?xml-stylesheet/i.test(xml)) throw new Error("Unsupported XML");
  const tree = new DOMParser().parseFromString(xml, "application/xml");
  if (tree.getElementsByTagName("parsererror").length) throw new Error("Invalid XML");
  const walker = tree.createTreeWalker(tree, NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_PROCESSING_INSTRUCTION);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  for (const node of comments) node.parentNode?.removeChild(node);
  return tree;
}

function serialize(tree: Document) {
  return strToU8(new XMLSerializer().serializeToString(tree));
}

function unwrap(element: Element) {
  while (element.firstChild) element.before(element.firstChild);
  element.remove();
}

function cleanMarkup(tree: Document, localLinks: Set<string>) {
  const references = new Set<string>();
  const bookmarks = new Map<string, Element>();
  const anchors = new Set(Array.from(tree.getElementsByTagNameNS(word, "hyperlink"), node => node.getAttributeNS(word, "anchor")));
  const fields: Element[][] = [];
  for (const el of Array.from(tree.getElementsByTagName("*"))) {
    if (!el.isConnected) continue;
    const name = el.localName;
    const isWord = el.namespaceURI === word || el.namespaceURI?.includes("/office/word/");
    if (isWord && hidden.test(name)) {
      el.remove();
      continue;
    }
    if (isWord && (name === "del" || name === "moveFrom" || name === "cellDel")) {
      const parent = el.parentElement;
      if (parent?.localName === "trPr") parent.parentElement?.remove();
      else if (name === "cellDel") throw new Error("table");
      else if (parent?.localName === "rPr" && parent.parentElement?.localName === "pPr") {
        // A deleted paragraph mark joins the text to the following paragraph.
        const paragraph = parent.parentElement.parentElement!;
        const next = paragraph.nextElementSibling;
        if (next?.localName !== "p") throw new Error("paragraph");
        parent.parentElement.remove();
        const props = next.firstElementChild;
        if (props?.localName === "pPr") props.after(...paragraph.childNodes);
        else next.prepend(...paragraph.childNodes);
        paragraph.remove();
      } else {
        // A bookmark can start inside deleted text and continue into the final text.
        for (const marker of el.querySelectorAll("bookmarkStart, bookmarkEnd")) el.before(marker);
        el.remove();
      }
      continue;
    }
    if (isWord && /^(ins|moveTo|conflictIns|customXml)$/.test(name)) {
      unwrap(el);
      continue;
    }
    if (isWord && name === "bookmarkStart") bookmarks.set(el.getAttributeNS(word, "id")!, el);
    if (isWord && name === "bookmarkEnd") {
      const start = bookmarks.get(el.getAttributeNS(word, "id")!);
      if (start && start.nextElementSibling === el && !anchors.has(start.getAttributeNS(word, "name"))) {
        start.remove();
        el.remove();
      }
    }
    if (isWord && name === "fldChar") {
      const type = el.getAttributeNS(word, "fldCharType");
      if (type === "begin") fields.push([el]);
      else if (type === "end") {
        const field = fields.pop();
        if (!field) throw new Error("field");
        const instruction = field.filter(n => n.localName === "instrText").map(n => n.textContent).join("");
        if (privateField(instruction)) {
          for (const node of field) node.remove();
          el.remove();
        }
      } else fields.at(-1)?.push(el);
    }
    if (isWord && name === "instrText") {
      if (!fields.length) throw new Error("field");
      fields.at(-1)!.push(el);
    }
    if (isWord && name === "fldSimple" && privateField(el.getAttributeNS(word, "instr") ?? "")) {
      unwrap(el);
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.startsWith("xmlns")) continue;
      if (attr.namespaceURI?.endsWith("/relationships") || attr.localName === "relid") references.add(attr.value);
      if (attr.localName === "id" && localLinks.has(attr.value)) {
        if (name === "hyperlink") unwrap(el);
        else if (name === "hlinkClick" || name === "hlinkHover") el.remove();
        else throw new Error("link");
      } else if (/^(rsid.*|paraId|textId|anchorId|editId|author|initials|dateUtc|userId|providerId)$/i.test(attr.localName)
        || (name === "hyperlink" && attr.localName === "history")) {
        el.removeAttributeNode(attr);
      } else if (localPath.test(attr.value) && !/^https?:\/\//i.test(attr.value)) {
        if (["name", "descr", "title", "alt", "tooltip", "href", "src", "sourceFileName"].includes(attr.localName)) {
          if (attr.localName === "name") attr.value = "Image";
          else el.removeAttributeNode(attr);
        } else throw new Error("path");
      }
    }
  }
  if (fields.length) throw new Error("field");
  return references;
}

function privateField(code: string) {
  return /^\s*(AUTHOR|USERNAME|USERADDRESS|USERINITIALS|LASTSAVEDBY|CREATEDATE|SAVEDATE|PRINTDATE|TEMPLATE|FILENAME|DOCVARIABLE|DOCPROPERTY|INCLUDETEXT|INCLUDEPICTURE|LINK|DDEAUTO?)\b/i.test(code)
    || (!/^\s*HYPERLINK\s+"?(?:https?:|mailto:|tel:|\\l\b)/i.test(code) && (localPath.test(code) || /^\s*HYPERLINK\b/i.test(code)));
}

async function cleanDocument(bytes: Uint8Array) {
  const limits = { maxUncompressedBytes: 64_000_000 };
  await verifyArchiveBytes(bytes, docx, limits);
  const files = unzipSync(bytes);
  const output: Record<string, Uint8Array> = Object.create(null);
  if (Object.keys(files).some(path => /^_xmlsignatures\/|vbaProject|\/embeddings\//i.test(path))) throw new Error("protected");
  const types = parse(files["[Content_Types].xml"]);
  if (!Array.from(types.documentElement.children).some(n => n.getAttribute("PartName") === "/word/document.xml"
    && n.getAttribute("ContentType") === docx + ".main+xml")) throw new Error("DOCX type");

  // Rebuild from reachable parts so deleted comments cannot leave attachments behind.
  const pending = new Set([""]);
  for (const part of pending) {
    const relsName = part.replace(/([^/]*)$/, "_rels/$1.rels");
    const links = new Set<string>();
    const rels = files[relsName] && parse(files[relsName]);
    const resources = new Map<Element, string>();
    if (rels) {
      for (const rel of Array.from(rels.documentElement.children)) {
        const kind = rel.getAttribute("Type")?.split("/").pop() ?? "";
        const target = rel.getAttribute("Target") ?? "";
        if (/^(comments.*|people|person|authors|userNames|attachedTemplate|customXml.*|thumbnail|core-properties|extended-properties|custom-properties|recipientData|mailMergeSource|odso)$/i.test(kind)) {
          rel.remove();
          continue;
        }
        if (/signature|vba|oleObject|aFChunk|package/i.test(kind)) throw new Error("protected");
        if (rel.getAttribute("TargetMode") === "External" || localPath.test(target)) {
          if (kind !== "hyperlink") throw new Error("linked");
          if (!/^(https?:\/\/|mailto:|tel:|#)/i.test(target)) {
            links.add(rel.getAttribute("Id")!);
            rel.remove();
          }
        } else {
          const path = new URL(target, "https://doc.invalid/" + part);
          const key = decodeURIComponent(path.pathname.slice(1));
          if (metadata.test(key)) rel.remove();
          else {
            if (path.origin !== "https://doc.invalid" || !Object.hasOwn(files, key)) throw new Error("Broken reference");
            if (kind === "image") resources.set(rel, key);
            else pending.add(key);
          }
        }
      }
    }
    if (/\.xml$/i.test(part)) {
      const tree = parse(files[part]);
      if (part === "word/document.xml" && (tree.documentElement.namespaceURI !== word || !tree.getElementsByTagNameNS(word, "body").length)) throw new Error("Word version");
      const references = cleanMarkup(tree, links);
      for (const rel of Array.from(rels?.documentElement.children ?? [])) {
        const image = resources.get(rel);
        if (!image && !rel.getAttribute("Type")?.endsWith("/hyperlink")) continue;
        if (!references.has(rel.getAttribute("Id")!)) rel.remove();
        else if (image) pending.add(image);
      }
      output[part] = serialize(tree);
    } else if (/\.(jpe?g|png)$/i.test(part)) {
      output[part] = cleanImage(files[part], /\.png$/i.test(part));
    } else if (part) throw new Error("embedded");
    if (rels?.documentElement.childElementCount) output[relsName] = serialize(rels);
  }
  if (!output["word/document.xml"]) throw new Error("Missing document");
  for (const node of Array.from(types.documentElement.children)) {
    const name = node.getAttribute("PartName");
    if (name && !output[decodeURIComponent(name.slice(1))]) node.remove();
  }
  output["[Content_Types].xml"] = serialize(types);
  const result = zipSync(output, { mtime: new Date(2000, 0, 1), level: 6 });
  await verifyArchiveBytes(result, docx, limits);
  return result;
}

export async function cleanCopy(file: File, maxBytes: number) {
  if (file.size > maxBytes) throw new Error("size");
  const extension = file.name.match(/\.(docx|jpe?g|png)$/i)?.[1].toLowerCase();
  if (!extension) throw new Error("format");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const png = extension === "png";
  const result = extension === "docx" ? await cleanDocument(bytes) : cleanImage(bytes, png);
  const type = extension === "docx" ? docx : png ? "image/png" : "image/jpeg";
  return new File([new Uint8Array(result)], "clean-copy." + extension, { type });
}
