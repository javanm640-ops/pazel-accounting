import { describe, it, expect } from 'vitest';
import { openDb } from '../src/main/db';
import { AccountingService } from '../src/main/service';

describe('bank accounts are user-created', () => {
  it('fresh db has only cash box, no بانک اول/دوم', () => {
    const s = new AccountingService(openDb(':memory:'));
    expect(s.listBankAccounts(true).map((b: any) => b.name)).toEqual(['صندوق نقدی']);
  });
  it('user creates bank account with opening balance into opening draft', () => {
    const s = new AccountingService(openDb(':memory:'));
    const bank = s.listBanks()[0];
    const id = s.createBankAccount({ name: 'حساب ملت فروشگاه', bankId: bank.id, accountNumber: '123', iban: 'IR123', accountHolder: 'مهدی', openingBalanceRials: 5000000 });
    const row = s.listBankAccounts(true).find((b: any) => b.id === id);
    expect(row.account_number).toBe('123'); expect(row.iban).toBe('IR123');
    const draft = s.getOpeningDraft();
    expect(draft.lines.some((l: any) => l.section === 'money' && l.refId === id && l.amountRials === 5000000)).toBe(true);
  });
  it('card payment without bank account errors in Persian', () => {
    const s = new AccountingService(openDb(':memory:'));
    const p = s.createProduct({ category: 'عمومی', name: 'عسل', unit: 'count', storePriceRials: 1000, sitePriceRials: 1000 });
    s.postPurchase({ supplierId: s.createSupplier({ name: 'ت' }), lines: [{ productId: p.id, qty: 5, unitPriceRials: 100 }] });
    expect(() => s.postSale({ lines: [{ productId: p.id, qty: 1 }], payments: [{ method: 'card_reader', amountRials: 1000 }] }))
      .toThrow(/حساب بانکی خودتان را بسازید/);
  });
});
