// 文档领域包：在一个文件夹里写文档、方案用到的产物类型和提示词。
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../../paths.ts';
import type { Pack } from '../types.ts';

// schema 按 OpenAI 严格模式写（全部必填、禁额外字段），两家都能用。
const briefSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'purpose', 'audience', 'background', 'decided', 'constraints', 'non_goals', 'acceptance'],
  properties: {
    title: { type: 'string', description: '文档的暂定标题' },
    purpose: { type: 'string', description: '这份文档要解决什么问题、读完之后读者应该做什么或知道什么' },
    audience: { type: 'string', description: '给谁看，他们已经知道什么、在意什么' },
    background: { type: 'string', description: '相关的现状，文件夹里可用的参考材料' },
    decided: { type: 'string', description: '讨论中已定稿的具体内容，Markdown，完整保留细节；没有则写「无」' },
    constraints: { type: 'array', items: { type: 'string' }, description: '篇幅、语气、格式、文件名等' },
    non_goals: { type: 'array', items: { type: 'string' }, description: '明确不写的内容' },
    acceptance: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['id', 'text'], properties: { id: { type: 'string' }, text: { type: 'string' } } },
    },
  },
} as const;

function renderBrief(b: any): string {
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- （无）');
  return `# ${b.title}

## 目的
${b.purpose}

## 读者
${b.audience}

## 背景与材料
${b.background}

## 已定内容
${b.decided}

## 约束
${list(b.constraints)}

## 不写
${list(b.non_goals)}

## 要求
${b.acceptance.map((a: any) => `- **${a.id}** ${a.text}`).join('\n')}
`;
}

function judgeSchema(keys: string[], names: string[]) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['scores', 'recommendation', 'rationale', 'final_outline'],
    properties: {
      scores: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false, required: ['criterion', ...keys, 'note'],
          properties: { criterion: { type: 'string' }, ...Object.fromEntries(keys.map((k) => [k, { type: 'number' }])), note: { type: 'string' } },
        },
      },
      recommendation: { type: 'string', enum: [...names, '合并'] },
      rationale: { type: 'string' },
      final_outline: { type: 'string', description: '定稿大纲全文 Markdown' },
    },
  };
}

function renderJudge(r: any, keys: string[], names: string[], map: Record<string, string>): string {
  const rows = r.scores.map((s: any) => `| ${s.criterion} | ${keys.map((k) => s[k]).join(' | ')} | ${s.note} |`).join('\n');
  return `# 评审结果

（${names.map((n) => `${n} = 大纲 ${map[n]}`).join('，')}）

| 维度 | ${names.join(' | ')} | 说明 |
|---${'|---'.repeat(names.length)}|---|
${rows}

**推荐：${r.recommendation}**

${r.rationale}
`;
}

const verifySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'summary', 'items', 'issues'],
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail'] },
    summary: { type: 'string', description: '给用户的汇报，三五句话' },
    items: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['id', 'title', 'status', 'evidence'],
        properties: { id: { type: 'string' }, title: { type: 'string' }, status: { type: 'string', enum: ['pass', 'issue', 'fail', 'manual'] }, evidence: { type: 'string' } },
      },
    },
    issues: { type: 'array', items: { type: 'string' } },
  },
} as const;

const MARK: Record<string, string> = { pass: '✅', issue: '⚠️', fail: '❌', manual: '👤 待人工验收' };

function renderVerify(v: any): string {
  return `# 复核报告：${v.verdict === 'pass' ? '通过' : '不通过'}

${v.summary}

| 项 | 内容 | 结论 | 证据 |
|---|---|---|---|
${v.items.map((i: any) => `| ${i.id} | ${i.title} | ${MARK[i.status] ?? i.status} | ${i.evidence.replace(/\n/g, ' ')} |`).join('\n')}

## 待修改
${v.issues.length ? v.issues.map((x: string, i: number) => `${i + 1}. ${x}`).join('\n') : '（无）'}
`;
}

// 提示词文件末尾的那一个换行是编辑器加的，不算内容
const dir = join(ROOT, 'src', 'packs', 'docs', 'prompts');
const prompts = Object.fromEntries(
  readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => [f.slice(0, -3), readFileSync(join(dir, f), 'utf8').replace(/\n$/, '')]),
);

export const docsPack: Pack = {
  name: 'docs',
  label: '写文档',
  workspace: 'folder',
  // 成稿是文稿：拍板和复核时直接看原文（docx 会取出里面的文字）
  preview: (f) => /\.(md|markdown|txt|docx)$/i.test(f),
  types: {
    text: { label: '需求', file: 'text.md', view: 'markdown' },
    brief: { label: '写作简报', short: '简报', file: 'brief.md', view: 'markdown', schema: briefSchema, render: renderBrief },
    outline: { label: '大纲', file: 'outline.md', view: 'markdown' },
    scores: { label: '评审结果', file: 'review.json', view: 'review' },
    changeset: { label: '文档改动', file: 'diff.patch', view: 'diff' },
    check: { label: '检查结果', file: 'check.json', view: 'markdown' },
    findings: { label: '复核报告', file: 'verify.json', view: 'verify', schema: verifySchema, render: renderVerify },
  },
  prompts,
  judge: { schema: judgeSchema, render: renderJudge, final: (r) => r.final_outline },
};
