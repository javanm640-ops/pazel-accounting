import { driver, type Driver } from 'driver.js';
import 'driver.js/dist/driver.css';
import { TOUR_DONE, TOUR_NEXT, TOUR_PREV, type HelpTour } from '../shared/help';

/**
 * تور آموزشی روی خود صفحه با driver.js (داخل برنامه، بدون اینترنت).
 * تور هیچ‌چیز ثبت نمی‌کند: کلیک روی صفحه بسته است و کلیدهای ثبت فاکتور هم کار نمی‌کنند.
 * Esc تور را می‌بندد و فوکوس به جای قبلی برمی‌گردد تا کار با کیبورد ادامه پیدا کند.
 */
let active: Driver | null = null;

export function startTour(tour: HelpTour, goIntent: (page: string, intent?: string) => void) {
  active?.destroy();
  const prevFocus = document.activeElement as HTMLElement | null;
  // اول به همان صفحه برو؛ برای چک، فرم ثبت هم با همین intent باز می‌شود.
  goIntent(tour.page, tour.intent);
  window.setTimeout(() => {
    const steps = tour.steps.filter(s => document.querySelector(`[data-tour="${s.target}"]`));
    if (!steps.length) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        active?.destroy();
      } else if (/^F\d{1,2}$/.test(e.key) || ((e.ctrlKey || e.metaKey) && e.key === 'Enter')) {
        // وسط تور، کلید ثبت فاکتور و میان‌برها نباید چیزی ثبت کنند.
        e.preventDefault(); e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    active = driver({
      showProgress: true,
      progressText: '{{current}} از {{total}}',
      nextBtnText: TOUR_NEXT,
      prevBtnText: TOUR_PREV,
      doneBtnText: TOUR_DONE,
      popoverClass: 'pazel-tour',
      allowClose: true,
      overlayClickBehavior: 'close',
      disableActiveInteraction: true,
      stagePadding: 6,
      stageRadius: 12,
      onPopoverRender: popover => {
        popover.progress.textContent = (popover.progress.textContent ?? '')
          .replace(/[0-9]/g, d => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
      },
      steps: steps.map(s => ({
        element: `[data-tour="${s.target}"]`,
        popover: { title: s.title, description: s.text, side: 'bottom' as const, align: 'center' as const },
      })),
      onDestroyed: () => {
        window.removeEventListener('keydown', onKey, true);
        active = null;
        prevFocus?.focus?.();
      },
    });
    active.drive();
  }, 450);
}
