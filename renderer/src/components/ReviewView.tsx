import { Markdown } from './Markdown.tsx';

// 匿名名字在评分表里的字段名
const KEY: Record<string, string> = { 甲: 'jia', 乙: 'yi', 丙: 'bing', 丁: 'ding', 戊: 'wu', 己: 'ji', 庚: 'geng', 辛: 'xin' };
// 评分条都用中性色，靠位置区分；最高分那条加深
const COLORS = ['bg-mute', 'bg-mute', 'bg-mute', 'bg-mute'];

interface Review {
  // 匿名名字 → 候选原名
  map: Record<string, string>;
  // 候选叫什么（方案、大纲……）；老的记录里没有
  label?: string;
  scores: ({ criterion: string; note: string } & Record<string, number | string>)[];
  recommendation: string;
  rationale: string;
}

function Bar({ v, win, color }: { v: number; win: boolean; color: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-line">
        <div className={`h-full ${color}`} style={{ width: `${v * 10}%` }} />
      </div>
      <span className={`w-5 text-right font-mono text-xs ${win ? 'text-ink' : 'text-mute'}`}>{v}</span>
    </div>
  );
}

export function ReviewView({ data }: { data: Review }) {
  const names = Object.keys(data.map);
  const score = (s: Review['scores'][number], name: string) => Number(s[KEY[name]] ?? 0);
  const sum = (name: string) => data.scores.reduce((a, s) => a + score(s, name), 0);
  const label = (name: string) => `${name}（${data.label ?? '方案'} ${data.map[name]}）`;
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-4 rounded-lg border border-accent-dim/60 bg-accent-dim/15 px-4 py-3">
        <div className="text-sm text-mute">推荐</div>
        <div className="text-xl font-semibold text-accent">{data.recommendation === '合并' ? `合并${names.length === 2 ? '两' : names.length}份` : label(data.recommendation)}</div>
        <div className="ml-auto text-xs text-mute">总分　{names.map((n) => `${n} ${sum(n)}`).join('　·　')}</div>
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-mute">
            <th className="pb-2 font-normal">维度</th>
            {names.map((n) => <th key={n} className="pb-2 font-normal">{label(n)}</th>)}
            <th className="pb-2 font-normal">说明</th>
          </tr>
        </thead>
        <tbody>
          {data.scores.map((s) => {
            const best = Math.max(...names.map((n) => score(s, n)));
            return (
              <tr key={s.criterion} className="border-t border-line align-top">
                <td className="py-2.5 pr-3 font-medium whitespace-nowrap">{s.criterion}</td>
                {names.map((n, i) => <td key={n} className="py-2.5 pr-3"><Bar v={score(s, n)} win={score(s, n) >= best} color={COLORS[i % COLORS.length]} /></td>)}
                <td className="py-2.5 text-xs leading-relaxed text-mute">{s.note}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div>
        <div className="mb-1 text-xs text-mute">理由</div>
        <Markdown text={data.rationale} />
      </div>
    </div>
  );
}
