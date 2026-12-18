import { Component, type ReactNode } from 'react';

/** اگر صفحه‌ای خطا داد، به‌جای صفحهٔ سفید پیام فارسی و دکمهٔ بارگذاری دوباره نشان بده. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error('Page crash:', error); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="glass" style={{ padding: 28, maxWidth: 560, margin: '40px auto', textAlign: 'center' }}>
        <h3>این صفحه با خطا روبه‌رو شد</h3>
        <p className="muted">داده‌های شما سالم‌اند و چیزی از دست نرفته است. صفحه را دوباره بارگذاری کنید؛
          اگر باز هم آمد، متن خطای زیر را برای پشتیبانی بفرستید.</p>
        <p className="muted" dir="ltr" style={{ fontSize: 12 }}>{this.state.error.message}</p>
        <button className="btn primary" onClick={() => this.setState({ error: null })}>بارگذاری دوبارهٔ صفحه</button>
      </div>
    );
  }
}
