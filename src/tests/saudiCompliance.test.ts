import { describe, expect, it } from 'vitest';
import type { Tenant } from '../contracts/types';
import { suggestCashTenders } from '../services/cashTender';
import { buildZatcaUbl21Xml } from '../services/mathEngine';
import {
  getReceiptTitleAr,
  getTaxQrVatNumber,
  getZatcaReadiness,
  interpretGatewayResponse,
  isChargingVatWithoutValidNumber,
  isValidSaudiVat,
  normalizeTaxDigits,
} from '../services/saudiCompliance';

const SAR_BILLS = [5, 10, 20, 50, 100, 200, 500];
const tenant = (over: Partial<Tenant> = {}) =>
  ({
    name_ar: 'منشأة اختبار',
    vat_number: '310123456700003',
    cr_number: '1131234567',
    currency_code: 'SAR',
    vat_mode: 'exclusive',
    vat_rate: 15,
    address: '',
    zatca_config: {
      env: 'production',
      icv: 0,
      last_pih: 'x',
      street: 'طريق الملك',
      building: '1234',
      district: 'الريان',
      city: 'بريدة',
      postal_code: '52379',
      proxy_url: 'https://gateway.example.com/report',
    },
    ...over,
  }) as Tenant;

describe('Saudi VAT identity', () => {
  it('validates VAT numbers, including Arabic digits and spacing', () => {
    expect(isValidSaudiVat('310123456700003')).toBe(true);
    expect(isValidSaudiVat('٣١٠١٢٣٤٥٦٧٠٠٠٠٣')).toBe(true);
    expect(normalizeTaxDigits(' 3101 2345-6700003 ')).toBe('310123456700003');
    expect(isValidSaudiVat('31012345670000')).toBe(false);
    expect(isValidSaudiVat('210123456700003')).toBe(false);
    expect(isValidSaudiVat('300000000000003')).toBe(false);
  });

  it('never issues a tax QR or tax title without a real VAT number', () => {
    expect(getTaxQrVatNumber(tenant({ vat_number: '' }))).toBeNull();
    expect(getTaxQrVatNumber(tenant({ vat_number: '300000000000003' }))).toBeNull();
    expect(getReceiptTitleAr(tenant({ vat_number: '' }))).toBe('إيصال بيع');
    expect(getReceiptTitleAr(tenant())).toBe('فاتورة ضريبية مبسطة');
    expect(getTaxQrVatNumber(tenant({ currency_code: 'EGP', vat_number: '123456789' }))).toBe('123456789');
    expect(isChargingVatWithoutValidNumber(tenant({ vat_number: '' }))).toBe(true);
    expect(isChargingVatWithoutValidNumber(tenant({ vat_number: '', vat_mode: 'none' }))).toBe(false);
  });

  it('does not invent a VAT number, CR, or address in the invoice XML', () => {
    const xml = buildZatcaUbl21Xml({
      docNumber: 'INV-1',
      createdAt: '2026-12-24T10:00:00.000Z',
      total: 115,
      vatAmount: 15,
      items: [{ name_ar: 'كنافة', qty: 1, unit_price: 100 }],
      typeCode: '388',
      uuid: 'u',
      icv: 1,
      pih: 'p',
      tenant: tenant({ vat_number: '', cr_number: '', zatca_config: undefined as never }),
    });
    for (const fake of ['300000000000003', '1010000000', 'Main St', '>1234<', '>12345<', 'Riyadh']) {
      expect(xml).not.toContain(fake);
    }
  });
});

describe('ZATCA reporting status', () => {
  it('only accepts an explicit acceptance from the gateway', () => {
    expect(interpretGatewayResponse(true, 200, { reportingStatus: 'REPORTED' }).status).toBe('reported');
    expect(interpretGatewayResponse(true, 200, { clearanceStatus: 'CLEARED' }).status).toBe('cleared');
    expect(interpretGatewayResponse(true, 200, null).status).toBe('failed');
    expect(interpretGatewayResponse(true, 200, {}).status).toBe('failed');
    expect(interpretGatewayResponse(true, 200, { ok: false, status: 'REPORTED' }).status).toBe('failed');
    expect(interpretGatewayResponse(true, 200, { status: 'NOT_REPORTED' }).status).toBe('failed');
    expect(interpretGatewayResponse(false, 400, { reportingStatus: 'REPORTED' }).status).toBe('failed');
  });

  it('is connected only with full identity, a gateway, and the production environment', () => {
    expect(getZatcaReadiness(tenant()).connected).toBe(true);
    const t = tenant();
    expect(
      getZatcaReadiness({ ...t, zatca_config: { ...t.zatca_config, env: 'sandbox' } }).connected
    ).toBe(false);
    expect(
      getZatcaReadiness({ ...t, zatca_config: { ...t.zatca_config, proxy_url: '' } }).connected
    ).toBe(false);
  });
});

describe('cash suggestions', () => {
  it('suggests only amounts that cover the bill', () => {
    expect(suggestCashTenders(162.15, SAR_BILLS)).toEqual([165, 170, 200, 500]);
    expect(suggestCashTenders(50, SAR_BILLS)).toEqual([60, 100, 200, 500]);
    expect(suggestCashTenders(0, SAR_BILLS)).toEqual([]);
    for (const total of [3.5, 19.99, 100, 487.3, 1201]) {
      expect(suggestCashTenders(total, SAR_BILLS).every((v) => v > total)).toBe(true);
    }
  });
});
