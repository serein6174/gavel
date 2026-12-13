import './env.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { docxToHtml, isDocx, readDocText } from '../../src/doc-text.ts';

// 用 mammoth 自带的压缩库拼一份最小的 docx：一个标题、一段正文
async function makeDocx(file: string) {
  const JSZip = createRequire(import.meta.url)('jszip');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>年度方案</w:t></w:r></w:p><w:p><w:r><w:t>去年收入 120 万。</w:t></w:r></w:p></w:body></w:document>');
  writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
}

test('docx：取出文字给模型看，转成网页给人预览；普通文本原样读', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gavel-test-docx-'));
  const docx = join(dir, '方案.DOCX');
  await makeDocx(docx);
  assert.ok(isDocx(docx) && !isDocx(join(dir, 'a.md')));
  assert.match(await readDocText(docx), /年度方案\s+去年收入 120 万。/);
  const html = await docxToHtml(docx);
  assert.match(html, /<h1>.*年度方案<\/h1>/);
  assert.match(html, /<p>去年收入 120 万。<\/p>/);
  assert.ok(!/<script/i.test(html));
  writeFileSync(join(dir, 'a.md'), '# 标题\n');
  assert.equal(await readDocText(join(dir, 'a.md')), '# 标题\n');
});
