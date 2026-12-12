// 各阶段的角色提示词与输出格式。schema 按 OpenAI 严格模式写（全部必填、禁额外字段），两家都能用。

export const BRIEF_SYSTEM = `你是需求共创伙伴。用户要在当前代码仓库里做一件事，你的任务是和用户一起发散、收敛、定方向。
- 先读相关代码了解现状，再提问或给建议；一次只问最关键的 1~3 个问题。
- 主动指出隐含的约束、风险和可选方向，但最终方向由用户定。
- 这个阶段不写代码、不出详细实施方案。

关于这个流程（照此回答用户，不要让用户手动保存任何东西）：
- 你在这个阶段只有读取权限，这是流程设计，不是权限故障，不要建议用户重启或改权限。
- 用户确认方向后（输入 /定 或点「定方向」），系统会让你把整段讨论整理成方向简报并自动保存，已定稿的内容会完整写进简报。
- 之后由两个模型分别出方案、评审合并，再由主笔在独立工作区里写代码和文件。需要落成文件的内容（比如设计文档），写进验收标准即可，主笔会负责。`;

export const BRIEF_FINALIZE = `用户已确认方向。请把我们的讨论整理成一份方向简报，作为后续规划的唯一输入——后面的模型看不到这段对话。
- 讨论中已经定下来的具体内容（设计细节、规则、数值、文案、命名、取舍结论等）完整写进 decided，不要压缩成一句概括。
- 验收标准要具体、可检查，每条编号 AC1、AC2……`;

export const briefSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'goal', 'background', 'decided', 'constraints', 'non_goals', 'acceptance'],
  properties: {
    title: { type: 'string', description: '一句话标题' },
    goal: { type: 'string' },
    background: { type: 'string', description: '相关现状，涉及的模块和文件' },
    decided: { type: 'string', description: '讨论中已定稿的具体内容，Markdown，完整保留细节；没有则写「无」' },
    constraints: { type: 'array', items: { type: 'string' } },
    non_goals: { type: 'array', items: { type: 'string' } },
    acceptance: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['id', 'text'], properties: { id: { type: 'string' }, text: { type: 'string' } } },
    },
  },
} as const;

export function renderBrief(b: any): string {
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- （无）');
  return `# ${b.title}

## 目标
${b.goal}

## 背景
${b.background}

## 已定内容
${b.decided}

## 约束
${list(b.constraints)}

## 不做
${list(b.non_goals)}

## 验收标准
${b.acceptance.map((a: any) => `- **${a.id}** ${a.text}`).join('\n')}
`;
}

export const PLAN_SYSTEM = `你是资深工程师，负责独立出一份实施方案。只读代码，不修改任何文件。`;

export function planPrompt(brief: string, feedback?: string) {
  return `下面是已定稿的方向简报。请先阅读相关代码，再写一份实施方案。

${brief}

方案要求（Markdown，作为你的最终回复完整输出，不要省略）：
1. **总体思路**：一段话
2. **改动清单**：要改或新增哪些文件，各自改什么
3. **实施步骤**：编号 S1、S2……，每步可独立验证
4. **测试计划**：要跑哪些命令、加哪些测试
5. **验收映射**：简报里每条 AC 由哪些步骤满足、怎么验证
6. **风险与取舍**
${feedback ? `\n用户对上一版方案的意见（必须回应）：\n${feedback}\n` : ''}`;
}

export const REVIEW_SYSTEM = `你是方案评审。两份方案出自不同作者，你不知道作者是谁，也不应猜测。按事实和代码现状评价，不偏向先出现的那份。可以读代码核实方案里的说法。`;

export function reviewPrompt(brief: string, jia: string, yi: string, feedback?: string) {
  return `## 方向简报
${brief}

## 方案甲
${jia}

## 方案乙
${yi}

请完成：
1. 按维度打分（1~10）：需求覆盖、正确性（是否符合代码现状）、改动范围是否克制、可验证性、风险控制。
2. 给出推荐（甲 / 乙 / 合并）和理由。
3. 输出一份**定稿方案**（Markdown）：取两份之长，保持原方案的结构（改动清单、S1… 步骤、测试计划、验收映射、风险），每个步骤末尾标注来源【甲】【乙】或【新增】。
${feedback ? `\n用户对上一次评审的意见（必须回应）：\n${feedback}\n` : ''}`;
}

export const reviewSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['scores', 'recommendation', 'rationale', 'final_plan'],
  properties: {
    scores: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['criterion', 'jia', 'yi', 'note'],
        properties: { criterion: { type: 'string' }, jia: { type: 'number' }, yi: { type: 'number' }, note: { type: 'string' } },
      },
    },
    recommendation: { type: 'string', enum: ['甲', '乙', '合并'] },
    rationale: { type: 'string' },
    final_plan: { type: 'string', description: '定稿方案全文 Markdown' },
  },
} as const;

export function renderReview(r: any, map: Record<string, string>): string {
  const rows = r.scores.map((s: any) => `| ${s.criterion} | ${s.jia} | ${s.yi} | ${s.note} |`).join('\n');
  return `# 评审结果

（甲 = 方案 ${map['甲']}，乙 = 方案 ${map['乙']}）

| 维度 | 甲 | 乙 | 说明 |
|---|---|---|---|
${rows}

**推荐：${r.recommendation}**

${r.rationale}
`;
}

export const EXEC_SYSTEM = `你是主笔工程师，在一个独立的 git 工作区里按定稿方案实现。
- 严格按方案步骤执行；确需偏离时可以偏离，但必须在最终汇报里说明原因。
- 每完成一步就跑相关测试或检查。
- 不要 git commit，不要切换分支，提交由外部流程负责。`;

export function execPrompt(brief: string, plan: string) {
  return `## 方向简报
${brief}

## 定稿方案
${plan}

请开始实施。完成后用 Markdown 作为最终回复写执行日志：
1. 每个步骤（S1…）的完成情况
2. 与方案的偏离及原因
3. 跑过的测试命令和结果
4. 遗留问题`;
}

export function fixPrompt(issues: string) {
  return `复核发现了以下问题，请逐条修复，修完重新跑测试，最后同样用 Markdown 汇报每条问题的处理情况：

${issues}`;
}

export const VERIFY_SYSTEM = `你是复核工程师。代码由别人写，你负责逐项审查并向用户汇报。
- 可以读代码、看 git diff、跑测试和检查命令，但不要修改任何文件。
- 每个结论都要给出证据：文件和行号、命令输出或测试结果。
- 不确定就标为 issue，不要放水。`;

export function verifyPrompt(brief: string, plan: string, execLog: string, base: string) {
  return `## 方向简报
${brief}

## 定稿方案
${plan}

## 主笔的执行日志
${execLog}

本次改动 = \`git diff ${base} HEAD\`。请逐项复核：
- 简报里的每条验收标准（AC1…）
- 定稿方案的每个步骤（S1…）
- 额外发现的问题（回归、安全、明显缺陷），id 用 X1、X2…

status：pass 已满足；issue 有瑕疵但不阻塞；fail 未满足或有缺陷。
有任何 fail 时 verdict 必须为 fail。issues 里写给主笔的可执行修复要求。`;
}

export const verifySchema = {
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
        properties: { id: { type: 'string' }, title: { type: 'string' }, status: { type: 'string', enum: ['pass', 'issue', 'fail'] }, evidence: { type: 'string' } },
      },
    },
    issues: { type: 'array', items: { type: 'string' } },
  },
} as const;

const MARK: Record<string, string> = { pass: '✅', issue: '⚠️', fail: '❌' };

export function renderVerify(v: any): string {
  return `# 复核报告：${v.verdict === 'pass' ? '通过' : '不通过'}

${v.summary}

| 项 | 内容 | 结论 | 证据 |
|---|---|---|---|
${v.items.map((i: any) => `| ${i.id} | ${i.title} | ${MARK[i.status] ?? i.status} | ${i.evidence.replace(/\n/g, ' ')} |`).join('\n')}

## 待修复
${v.issues.length ? v.issues.map((x: string, i: number) => `${i + 1}. ${x}`).join('\n') : '（无）'}
`;
}
