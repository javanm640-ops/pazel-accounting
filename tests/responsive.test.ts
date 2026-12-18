import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(process.cwd(), 'src/renderer/styles.css'), 'utf8');
const ui = readFileSync(join(process.cwd(), 'src/renderer/ui.tsx'), 'utf8');
const main = readFileSync(join(process.cwd(), 'src/main/main.ts'), 'utf8');

describe('responsive sizing', () => {
  it('font and spacing scale with viewport (1366x768 .. 1920x1080)', () => {
    expect(css).toContain('font-size:clamp(13px,11px + .28vw,15px)');
    expect(css).toContain('@media(max-width:1180px)');
    expect(css).toContain('@media(max-height:820px)');
  });
  it('modal never traps user: sticky head, scrolling body, Esc close', () => {
    expect(css).toContain('.modal-body{overflow-y:auto');
    expect(css).toContain('max-height:calc(100dvh - 32px)');
    expect(css).toContain('.modal-back{display:flex;padding:16px;overflow-y:auto;z-index:200}');
    expect(css).toContain('margin:auto');
    expect(ui).toContain('createPortal(');
    expect(ui).toContain('document.body');
    expect(ui).toContain("e.key === 'Escape'");
    expect(ui).toContain('modal-close');
  });
  it('tables scroll with sticky header; suggest list not clipped', () => {
    expect(css).toContain('.table th{position:sticky');
    expect(css).toContain('.table-wrap:has(.suggest-box){overflow:visible');
  });
  it('window fits the display work area with sane minimum', () => {
    expect(main).toContain('workAreaSize');
    expect(main).toContain('minWidth');
  });
});
