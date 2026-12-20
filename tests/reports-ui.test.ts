import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const reports = readFileSync(join(process.cwd(), 'src/renderer/pages/Reports.tsx'), 'utf8');
const app = readFileSync(join(process.cwd(), 'src/renderer/App.tsx'), 'utf8');

describe('reports page has no duplicate in-page menu', () => {
  it('does not render REPORT_GROUPS as an in-page card menu', () => {
    expect(reports).not.toContain("gridTemplateColumns: '260px 1fr'");
    expect(reports).not.toContain('<Card title="گزارشات"');
    // REPORT_GROUPS data itself stays for the sidebar
    expect(reports).toContain('export const REPORT_GROUPS');
  });
  it('sidebar report items open the exact report via intent', () => {
    expect(app).toContain("intent: 'report:' + k");
    expect(reports).toContain("intent?.type.startsWith('report:')");
  });
  it('saved reports stay accessible as compact chips with delete', () => {
    expect(reports).toContain('گزارش‌های من:');
    expect(reports).toContain('removeSaved(x.name)');
    expect(reports).toContain('ذخیره در گزارش‌های من');
  });
  it('exports remain in report header', () => {
    expect(reports).toContain('خروجی Excel');
    expect(reports).toContain('خروجی PDF');
  });
});
