import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// 定稿方案里的来源标注【甲】【乙】【新增】渲染成小标：先替换成特殊链接，再由 a 组件接管
const SOURCE: Record<string, string> = { 甲: 'bg-panel2 text-ink', 乙: 'bg-panel2 text-ink', 新增: 'bg-warn/15 text-warn' };

function tagSources(md: string) {
  return md.replace(/【(甲|乙|新增)】/g, (_m, k) => `[${k}](#src-${encodeURIComponent(k)})`);
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        // 验收截图是直接嵌在文档里的图片：默认会被当成不安全的地址去掉，这里放行图片的 data 地址
        urlTransform={(url, key) => (key === 'src' && url.startsWith('data:image/') ? url : defaultUrlTransform(url))}
        components={{
          a: ({ href, children }) => {
            if (href?.startsWith('#src-')) {
              const k = decodeURIComponent(href.slice(5));
              return <span className={`mx-0.5 rounded px-1.5 py-px text-[11px] font-medium ${SOURCE[k] ?? ''}`}>{k}</span>;
            }
            return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
          },
        }}
      >
        {tagSources(text)}
      </ReactMarkdown>
    </div>
  );
}
