// 领域包：一个领域（写代码、写文档……）自带的产物类型和提示词。引擎核心只认这个接口。

export interface ArtifactType {
  // 给人看的名字，用在卡片标题和产出标签上
  label: string;
  // 更短的叫法，用在按钮上；不写就用 label
  short?: string;
  // 定稿文件名
  file: string;
  // 界面用哪种视图展示
  view: 'markdown' | 'diff' | 'review' | 'verify';
  // 有 schema 的类型由模型按结构输出，再用 render 转成给人看的 Markdown
  schema?: object;
  render?: (structured: any) => string;
}

export interface Pack {
  name: string;
  // 给人看的名字
  label: string;
  // 在哪干活：git 仓库的工作区，还是一个文件夹的副本
  workspace: 'git' | 'folder';
  // 执行积木拍板时，除了差异之外还把哪些改过的文件原样摆出来看（写文档时直接看成稿比看差异舒服）
  preview?: (file: string) => boolean;
  types: Record<string, ArtifactType>;
  // 内置提示词，模板里用 builtin:<名字> 引用
  prompts: Record<string, string>;
  // 比较积木的输出：评分 + 推荐 + 合并后的定稿（final 字段）。候选数量不同，结构也不同
  judge: {
    // keys：每份候选在评分里的字段名；names：对应的匿名名字（甲、乙…）
    schema: (keys: string[], names: string[]) => object;
    // map：匿名名字 → 候选原名
    render: (structured: any, keys: string[], names: string[], map: Record<string, string>) => string;
    // 从结构化输出里取出合并后的定稿全文
    final: (structured: any) => string;
  };
}

// 提示词模板：{{名字}} 替换成值；{{#名字}}…{{/名字}} 在值为空时整段去掉。
// 填进去的值不会再被当成模板解析（简报里出现花括号也没关系）。
export function renderPrompt(tpl: string, vars: Record<string, string | undefined>): string {
  const kept = tpl.replace(/\{\{#([\w.]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_m, name: string, body: string) => (vars[name] ? body : ''));
  return kept.replace(/\{\{([\w.]+)\}\}/g, (_m, name: string) => {
    const v = vars[name];
    if (v === undefined) throw new Error(`提示词里用到了 {{${name}}}，但这块积木没有这项内容`);
    return v;
  });
}
