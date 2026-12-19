import { ServiceCore, allocateMoney } from './service/core';
import { SyncCatalogMixin } from './service/syncCatalog';
import { SiteOrdersMixin } from './service/siteOrders';
import { NotesMixin } from './service/notes';
import { ProductsMixin } from './service/products';
import { DocumentsMixin } from './service/documents';
import { ChequesMixin } from './service/cheques';
import { PaymentsMixin } from './service/payments';
import { UsersMixin } from './service/users';
import { BackupMixin } from './service/backup';
import { ReportsMixin } from './service/reports';
import { LedgerMixin } from './service/ledger';
import { FiscalMixin } from './service/fiscal';
import { BooksMixin } from './service/books';
import { TreasuryMixin } from './service/treasury';
import { OpeningMixin } from './service/opening';
import { ScheduleMixin } from './service/schedule';
import { IntegrityMixin } from './service/integrity';

export type { SyncFetch, SyncFetchResponse, SyncRunOptions } from './service/core';

/**
 * سرویس حسابداری: هستهٔ مشترک (core) + ماژول هر حوزه در پوشهٔ service.
 * برای تغییر هر بخش فقط فایل همان حوزه را باز کن:
 * کالا و دسته‌بندی products، خرید و فروش documents، چک cheques،
 * گزارش reports، همگام‌سازی سایت syncCatalog و siteOrders،
 * کاربران و مجوزها users، پشتیبان backup، یادداشت notes،
 * سرفصل حساب‌ها، حساب‌های پیش‌فرض، دستهٔ هزینه و سند دستی ledger،
 * سال مالی، قفل ماه و بستن سال fiscal، دفاتر و صورت‌های مالی books،
 * مالیات، انتقال وجه، مغایرت بانکی و جریان وجوه نقد treasury،
 * ماندهٔ افتتاحیهٔ شروع کار opening، سند دوره‌ای و دارایی ثابت schedule، چکاپ سلامت integrity.
 */
export class AccountingService extends IntegrityMixin(ScheduleMixin(OpeningMixin(TreasuryMixin(BooksMixin(FiscalMixin(LedgerMixin(ReportsMixin(BackupMixin(UsersMixin(PaymentsMixin(
  ChequesMixin(DocumentsMixin(ProductsMixin(NotesMixin(SiteOrdersMixin(
    SyncCatalogMixin(ServiceCore))))))))))))))))) {
  constructor(db: ConstructorParameters<typeof ServiceCore>[0], dbPath?: string) { super(db, dbPath); }
  static allocate(total: number, weights: number[]): number[] {
    return allocateMoney(total, weights);
  }
}
