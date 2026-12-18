import { faNum, faMoney} from './api';
import { Empty } from './ui';

// محور نمودار: ورودی ریال است، برچسب تومان (کوتاه‌شده).
const short = (rials: number) => { const v = rials / 10; return v >= 1e9 ? faNum(v / 1e9) + ' میلیارد' : v >= 1e6 ? faNum(Math.round(v / 1e6)) + ' م' : faNum(v); };

export function LineChart({ points, labels, color = '#087F65' }: { points: number[]; labels: string[]; color?: string }) {
  if (!points.some(p => p > 0)) return <Empty text="هنوز فروشی ثبت نشده است" />;
  const w = 560, h = 190, pad = 34;
  const max = Math.max(...points) * 1.15 || 1;
  const x = (i: number) => pad + (i * (w - pad * 2)) / Math.max(1, points.length - 1);
  const y = (v: number) => h - 26 - (v / max) * (h - 56);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p)}`).join(' ');
  const area = `${line} L${x(points.length - 1)},${h - 26} L${x(0)},${h - 26} Z`;
  return (
    <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img">
      {[0.25, 0.5, 0.75, 1].map(f => <g key={f}>
        <line x1={pad} x2={w - pad} y1={y(max * f / 1.15)} y2={y(max * f / 1.15)} className="grid-line" />
        <text x={pad - 6} y={y(max * f / 1.15) + 4} className="axis" textAnchor="end">{short(max * f / 1.15)}</text></g>)}
      <path d={area} fill={color} opacity="0.14" />
      <path d={line} fill="none" stroke={color} strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round" />
      {points.map((p, i) => p > 0 && <circle key={i} cx={x(i)} cy={y(p)} r="3.4" fill="#fff" stroke={color} strokeWidth="2"><title>{labels[i]}: {faMoney(p)}</title></circle>)}
      {labels.map((l, i) => (i % Math.ceil(labels.length / 7) === 0 || i === labels.length - 1) &&
        <text key={i} x={x(i)} y={h - 6} className="axis" textAnchor="middle">{l}</text>)}
    </svg>
  );
}

export function BarChart({ groups, labels }: { groups: { name: string; color: string; values: number[] }[]; labels: string[] }) {
  if (!groups.some(g => g.values.some(v => v > 0))) return <Empty text="داده‌ای برای نمودار نیست" />;
  const w = 560, h = 200, pad = 36;
  const max = Math.max(...groups.flatMap(g => g.values)) * 1.15 || 1;
  const slot = (w - pad * 2) / labels.length;
  const bw = Math.min(16, (slot - 8) / groups.length);
  return (
    <div>
      <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img">
        {[0.5, 1].map(f => <g key={f}><line x1={pad} x2={w - pad} y1={h - 28 - (h - 58) * f / 1.15} y2={h - 28 - (h - 58) * f / 1.15} className="grid-line" />
          <text x={pad - 6} y={h - 24 - (h - 58) * f / 1.15} className="axis" textAnchor="end">{short(max * f / 1.15)}</text></g>)}
        {labels.map((l, i) => <g key={i}>
          {groups.map((g, gi) => {
            const bh = (g.values[i] / max) * (h - 58);
            return <rect key={gi} x={pad + i * slot + slot / 2 - (bw * groups.length) / 2 + gi * bw} y={h - 28 - bh}
              width={bw - 2} height={Math.max(0, bh)} rx="3" fill={g.color}><title>{g.name} {l}: {faMoney(g.values[i])}</title></rect>;
          })}
          <text x={pad + i * slot + slot / 2} y={h - 8} className="axis" textAnchor="middle">{l}</text>
        </g>)}
      </svg>
      <div className="legend">{groups.map(g => <span key={g.name}><i style={{ background: g.color }} />{g.name}</span>)}</div>
    </div>
  );
}

export function Donut({ parts }: { parts: { name: string; value: number; color: string }[] }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  if (!total) return <Empty text="هنوز داده‌ای برای این نمودار نیست" />;
  const r = 62, c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="donut-wrap">
      <svg viewBox="0 0 160 160" className="donut" role="img">
        <circle cx="80" cy="80" r={r} fill="none" stroke="#e3efec" strokeWidth="20" />
        {parts.map(p => {
          const frac = p.value / total;
          const el = <circle key={p.name} cx="80" cy="80" r={r} fill="none" stroke={p.color} strokeWidth="20"
            strokeDasharray={`${frac * c} ${c}`} strokeDashoffset={-offset * c} transform="rotate(-90 80 80)" />;
          offset += frac; return el;
        })}
        <text x="80" y="76" textAnchor="middle" className="donut-big">{faNum(Math.round((parts[0].value / total) * 100))}٪</text>
        <text x="80" y="96" textAnchor="middle" className="axis">{parts[0].name}</text>
      </svg>
      <div className="legend col">{parts.map(p => <span key={p.name}><i style={{ background: p.color }} />{p.name}: {faMoney(p.value)}</span>)}</div>
    </div>
  );
}
