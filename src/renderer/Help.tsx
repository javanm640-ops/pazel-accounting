import { useEffect, useMemo, useState } from 'react';
import { ARTICLES, articleById, pageHelp, searchHelp, tourByArticle, tourForPage, TOUR_BUTTON, type HelpArticle } from '../shared/help';
import { startTour } from './Tour';
import { Card, Icon, SearchBox } from './ui';

const GROUPS: HelpArticle['group'][] = ['شروع', 'فروش', 'خرید و انبار', 'پول و چک', 'سایت', 'حسابداری', 'تنظیمات'];

/** بدنهٔ یک آموزش: قدم‌های شماره‌دار، نکته‌ها و دکمهٔ رفتن به صفحه. */
export function ArticleBody({ article, goIntent, onClose }: {
  article: HelpArticle;
  goIntent: (page: string, intent?: string) => void;
  onClose?: () => void;
}) {
  const tour = tourByArticle(article.id);
  return (
    <div className="help-article-body">
      <ol className="help-steps">
        {article.steps.map((step, i) => <li key={i}>{step}</li>)}
      </ol>
      {!!article.tips?.length && (
        <ul className="help-tips">
          {article.tips.map((tip, i) => <li key={i}>{tip}</li>)}
        </ul>)}
      <div className="row">
      {article.goTo && (
        <button type="button" className="btn primary help-go"
          onClick={() => goIntent(article.goTo!.page, article.goTo!.intent)}>
          برو به همین صفحه
        </button>)}
      {tour && (
        <button type="button" className="btn help-go"
          onClick={() => { onClose?.(); startTour(tour, goIntent); }}>
          ▶ {TOUR_BUTTON}
        </button>)}
      </div>
    </div>
  );
}

/** پنل کناری راهنمای صفحهٔ جاری (F1 یا دکمهٔ «راهنما»)؛ کنار کار باز می‌ماند. */
export function HelpPanel({ page, intent, goIntent, onClose }: {
  page: string;
  intent?: string | null;
  goIntent: (page: string, intent?: string) => void;
  onClose: () => void;
}) {
  const help = pageHelp(page, intent);
  const tour = tourForPage(page);
  const [openArticle, setOpenArticle] = useState<string | null>(null);
  useEffect(() => { setOpenArticle(null); }, [page, intent]);
  if (!help) return null;
  return (
    <aside className="glass help-panel" aria-label={`راهنمای ${help.title}`}>
      <div className="help-panel-head">
        <h3><Icon name="book" size={19} />راهنما: {help.title}</h3>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="بستن راهنما" title="بستن (Esc)">
          <Icon name="x" size={17} />
        </button>
      </div>
      <div className="help-panel-body">
        <p className="help-what">{help.what}</p>
        {tour && (
          <button type="button" className="btn primary help-tour-btn"
            onClick={() => { onClose(); startTour(tour, goIntent); }}>
            ▶ {TOUR_BUTTON}
          </button>)}
        <ol className="help-steps">
          {help.steps.map((step, i) => <li key={i}>{step}</li>)}
        </ol>
        {!!help.tips?.length && (
          <>
            <h4 className="help-subhead">نکته‌ها</h4>
            <ul className="help-tips">
              {help.tips.map((tip, i) => <li key={i}>{tip}</li>)}
            </ul>
          </>)}
        {!!help.articles?.length && (
          <>
            <h4 className="help-subhead">آموزش‌های مرتبط</h4>
            <div className="help-article-list">
              {help.articles.map(id => {
                const article = articleById(id);
                if (!article) return null;
                const open = openArticle === id;
                return (
                  <div key={id} className="help-article">
                    <button type="button" className="help-article-head" aria-expanded={open}
                      onClick={() => setOpenArticle(open ? null : id)}>
                      <span>{article.title}</span>
                      <span className={`nav-chev ${open ? 'open' : ''}`}><Icon name="chevron" size={15} /></span>
                    </button>
                    {open && <ArticleBody article={article} goIntent={goIntent} onClose={onClose} />}
                  </div>);
              })}
            </div>
          </>)}
      </div>
    </aside>
  );
}

/** صفحهٔ «آموزش»: جست‌وجوی زنده + آموزش‌های دسته‌بندی‌شده. */
export function HelpPage({ goIntent }: { goIntent: (page: string, intent?: string) => void }) {
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const results = useMemo(() => (q.trim() ? searchHelp(q, ARTICLES.length) : null), [q]);

  const renderArticle = (article: HelpArticle) => {
    const open = openId === article.id;
    return (
      <div key={article.id} className="help-article">
        <button type="button" className="help-article-head" aria-expanded={open}
          onClick={() => setOpenId(open ? null : article.id)}>
          <span>{article.title}</span>
          <span className={`nav-chev ${open ? 'open' : ''}`}><Icon name="chevron" size={15} /></span>
        </button>
        {open && <ArticleBody article={article} goIntent={goIntent} />}
      </div>);
  };

  return (
    <div className="help-page">
      <Card title="آموزش" icon="book">
        <SearchBox value={q} onChange={setQ} placeholder="دنبال چه کاری هستید؟ مثلاً: مرجوعی، چک برگشت، چاپگر…" />
        {results !== null && (
          results.length
            ? <div className="help-article-list" style={{ marginTop: 12 }}>{results.map(renderArticle)}</div>
            : <p className="help-empty">آموزشی با این واژه پیدا نشد؛ یک واژهٔ ساده‌تر امتحان کنید.</p>
        )}
      </Card>
      {results === null && GROUPS.map(group => {
        const items = ARTICLES.filter(a => a.group === group);
        if (!items.length) return null;
        return (
          <Card key={group} title={group} icon="book">
            <div className="help-article-list">{items.map(renderArticle)}</div>
          </Card>);
      })}
    </div>
  );
}
