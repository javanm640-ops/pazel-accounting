import { contextBridge, ipcRenderer } from 'electron';

const methods = [
  'listProducts', 'createProduct', 'listCustomers', 'createCustomer', 'listSuppliers', 'createSupplier',
  'listBankAccounts', 'postSale', 'postPurchase', 'postSalesReturn', 'postPurchaseReturn', 'reverseDocument',
  'issueCheque', 'payCheque', 'listCheques', 'chequeAlerts', 'recordExpense', 'recordPartyPayment',
  'trialBalance', 'salesReport', 'lowStock', 'getDocument', 'listDocuments', 'partyBalance',
    'updateProduct', 'listUsers', 'dashboardStats', 'salesSeries', 'bestSellers', 'journalList', 'partyStatement', 'listPayments', 'bounceCheque',
] as const;

const api: Record<string, (...args: any[]) => Promise<any>> = {};
for (const m of methods) api[m] = (...args: any[]) => ipcRenderer.invoke(`api:${m}`, ...args);
contextBridge.exposeInMainWorld('api', api);
