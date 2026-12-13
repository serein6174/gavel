// 按产出类型选择渲染方式；version 变化时重新读取文件
import { useEffect, useState } from 'react';
import type { Artifact } from '../../../src/desk.ts';
import { api } from '../api.ts';
import { DiffView } from './DiffView.tsx';
import { Markdown } from './Markdown.tsx';
import { ReviewView } from './ReviewView.tsx';
import { VerifyView } from './VerifyView.tsx';

const source = (a: Artifact) => (a.kind === 'review' || a.kind === 'verify' ? a.json : a.path);

export function ArtifactView({ a, version = 0 }: { a: Artifact; version?: number }) {
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setText(null);
    api.readFile(source(a)).then(setText, (e) => setErr(String(e.message ?? e)));
  }, [source(a), version]);

  if (err) return <div className="p-6 text-sm text-bad">读取失败：{err}</div>;
  if (text === null) return <div className="p-6 text-sm text-mute">加载中…</div>;
  if (a.kind === 'diff') return <DiffView patch={text} />;
  let body;
  try {
    body = a.kind === 'review' ? <ReviewView data={JSON.parse(text)} /> : a.kind === 'verify' ? <VerifyView data={JSON.parse(text)} /> : <Markdown text={text} />;
  } catch {
    body = <Markdown text={text} />;
  }
  // 文稿限制在适合阅读的宽度，居中
  return <div className="h-full overflow-y-auto px-6 py-6"><div className="mx-auto max-w-[760px]">{body}</div></div>;
}
