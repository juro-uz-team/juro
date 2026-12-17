import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { chromium } from "playwright";
import sharp from "sharp";

test("the metadata cleaner creates a private, repeatable download and preserves final content", async t => {
  const bundle = await build({
    stdin: { resolveDir: fileURLToPath(new URL("../../", import.meta.url)), loader: "tsx", contents: `
      import { createRoot } from 'react-dom/client';
      import { MetadataCleaner } from './app/_platform/MetadataCleaner';
      createRoot(document.body).render(<MetadataCleaner locale="en" maxBytes={5000000} />);
    ` },
    write: false, bundle: true, jsx: "automatic", loader: { ".css": "empty" },
  });
  const browser = await chromium.launch({ channel: process.env.WORKSPACE_BROWSER_CHANNEL || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 740 }, reducedMotion: "reduce" });
  const requests = [];
  page.on("request", request => requests.push(request.url()));
  for (const file of ["globals", "_platform/workspace-title", "_platform/metadata-cleaner"]) {
    const css = await readFile(new URL("../../app/" + file + ".css", import.meta.url), "utf8");
    await page.addStyleTag({ content: css.replace('@import "tailwindcss";', "") });
  }
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const input = page.locator("input");
  const load = (name, buffer) => input.setInputFiles({ name, buffer, mimeType: "application/octet-stream" });
  async function clean(name, buffer) {
    await load(name, buffer);
    await page.locator("a[download], [role=alert]").first().waitFor();
    assert.equal(await page.getByRole("alert").count(), 0, await page.getByRole("alert").allTextContents() + "");
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download copy" }).click();
    const file = await download;
    assert.match(file.suggestedFilename(), /^clean-copy\./);
    await page.getByText("Another file").click();
    return readFile(await file.path());
  }
  const pixels = sharp({ create: { width: 8, height: 6, channels: 3, background: "#a89265" } });
  for (const ext of ["png", "jpeg"]) {
    const photo = await pixels.clone().withExif({ IFD0: { Artist: "PRIVATE" } }).toFormat(ext).toBuffer();
    const result = await clean("name." + ext, photo);
    assert.equal((await sharp(result).metadata()).exif, undefined);
    assert.deepEqual(await sharp(result).raw().toBuffer(), await sharp(photo).raw().toBuffer());
    assert.deepEqual(await clean("copy." + ext, result), result);
  }
  const original = await readFile(new URL("../../public/document-templates/receipt-ru.docx", import.meta.url));
  const parts = unzipSync(original);
  const xml = strFromU8(parts["word/document.xml"]);
  parts["word/document.xml"] = strToU8(xml.replace("<w:body>", `<w:body><w:p w:rsidR="00112233">
    <w:del w:author="PRIVATE"><w:bookmarkStart w:id="2" w:name="Kept"/><w:r><w:delText>PRIVATE</w:delText></w:r></w:del>
    <w:ins w:author="PRIVATE"><w:r><w:t>Final</w:t></w:r></w:ins>
    <w:bookmarkEnd w:id="2"/>
    <w:bookmarkStart w:id="1" w:name="PRIVATE"/><w:bookmarkEnd w:id="1"/>
    <w:hyperlink r:id="local"><w:r><w:t>Local</w:t></w:r></w:hyperlink>
    <w:hyperlink r:id="web"><w:r><w:t>Public</w:t></w:r></w:hyperlink></w:p>`));
  const rels = "word/_rels/document.xml.rels";
  parts[rels] = strToU8(strFromU8(parts[rels]).replace("</Relationships>", `
    <Relationship Id="local" Type="urn:test/hyperlink" Target="file:///C:/PRIVATE" TargetMode="External"/>
    <Relationship Id="web" Type="urn:test/hyperlink" Target="https://example.org/" TargetMode="External"/>
    <Relationship Id="comment" Type="urn:test/comments" Target="comments.xml"/></Relationships>`));
  parts["word/comments.xml"] = strToU8("<comments>PRIVATE</comments>");
  parts["customXml/item1.xml"] = strToU8("<secret>PRIVATE</secret>");
  const source = Buffer.from(zipSync(parts));
  const result = await clean("secret.docx", source);
  assert.deepEqual(await clean("copy.docx", result), result);
  const cleaned = unzipSync(result);
  assert.doesNotMatch(Object.keys(cleaned).join(","), /docProps|customXml|comments/);
  assert.doesNotMatch(Object.values(cleaned).map(data => Buffer.from(data).toString()).join(""), /PRIVATE|rsidR|file:\/\//);
  assert.match(strFromU8(cleaned[rels]), /https:\/\/example.org/);
  assert.match(strFromU8(cleaned["word/document.xml"]), /Final.*Local.*Public/s);
  assert.match(strFromU8(cleaned["word/document.xml"]), /Kept.*Final.*bookmarkEnd/s);
  assert.ok(cleaned["word/footer1.xml"] && cleaned["word/media/image1.png"]);
  await load("signed.docx", Buffer.from(zipSync({ ...parts, "_xmlsignatures/sig1.xml": strToU8("signed") })));
  assert.match(await page.getByRole("alert").innerText(), /signatures/);
  await load("large.png", Buffer.alloc(5000001));
  assert.match(await page.getByRole("alert").innerText(), /5 MB/);
  assert.equal(await page.locator("a[download]").count(), 0);
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
  assert.deepEqual(requests, []);
});
