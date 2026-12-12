// 领域包：一个领域（写代码、写文档……）自带的产物类型和提示词。引擎核心只认这个接口。

export interface ArtifactType {
  // 给人看的名字，用在卡片标题和产出标签上
  label: string;
  // 定稿文件名
  file: string;
  // 界面用哪种视图展示
  view: 'markdown' | 'diff' | 'review' | 'verify';
  // 有 schema 的类型由模型按结构输出，再用 render 转成给人看的 Markdown
  schema?: object;
  render?: (structured: any, extra?: any) => string;
}

export interface Pack {
  name: string;
  types: Record<string, ArtifactType>;
  // 内置提示词，模板里用 builtin:<名字> 引用
  prompts: Record<string, string>;
}
