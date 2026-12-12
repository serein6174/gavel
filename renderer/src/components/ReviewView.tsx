import { Markdown } from './Markdown.tsx';

interface Review {
  map: { 甲: string; 乙: string };
  scores: { criterion: string; jia: number; yi: number; note: string }[];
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
  const sum = (k: 'jia' | 'yi') => data.scores.reduce((a, s) => a + s[k], 0);
  const label = (k: '甲' | '乙') => `${k}（方案 ${data.map[k]}）`;
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-4 rounded-lg border border-accent-dim/60 bg-accent-dim/15 px-4 py-3">
        <div className="text-sm text-mute">推荐</div>
        <div className="text-xl font-semibold text-accent">{data.recommendation === '合并' ? '合并两份' : label(data.recommendation as '甲' | '乙')}</div>
        <div className="ml-auto text-xs text-mute">总分　甲 {sum('jia')}　·　乙 {sum('yi')}</div>
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-mute">
            <th className="pb-2 font-normal">维度</th>
            <th className="pb-2 font-normal">{label('甲')}</th>
            <th className="pb-2 font-normal">{label('乙')}</th>
            <th className="pb-2 font-normal">说明</th>
          </tr>
        </thead>
        <tbody>
          {data.scores.map((s) => (
            <tr key={s.criterion} className="border-t border-line align-top">
              <td className="py-2.5 pr-3 font-medium whitespace-nowrap">{s.criterion}</td>
              <td className="py-2.5 pr-3"><Bar v={s.jia} win={s.jia >= s.yi} color="bg-accent" /></td>
              <td className="py-2.5 pr-3"><Bar v={s.yi} win={s.yi >= s.jia} color="bg-[#8f8aff]" /></td>
              <td className="py-2.5 text-xs leading-relaxed text-mute">{s.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        <div className="mb-1 text-xs text-mute">理由</div>
        <Markdown text={data.rationale} />
      </div>
    </div>
  );
}
