// 读文档：纯文本直接读；docx 取出里面的文字（给复核的模型看），或者转成网页（给人预览）。
import { readFile } from 'node:fs/promises';
import mammoth from 'mammoth';

export const isDocx = (path: string) => /\.docx$/i.test(path);

// 给模型看的文字
export async function readDocText(path: string): Promise<string> {
  if (!isDocx(path)) return readFile(path, 'utf8');
  return (await mammoth.extractRawText({ path })).value;
}

// 给人预览的网页片段。mammoth 只产出标题、段落、列表、表格、图片这类内容，不会带脚本
export async function docxToHtml(path: string): Promise<string> {
  return (await mammoth.convertToHtml({ path })).value;
}
