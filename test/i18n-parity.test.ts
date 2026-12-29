import { describe, expect, it } from 'vitest';
import { dict } from '../src/lib/i18n';
import enMessages from '../static/_locales/en/messages.json';
import zhMessages from '../static/_locales/zh_CN/messages.json';

function checkKeyParity(name: string, en: object, zh: object): void {
  const enKeys = new Set(Object.keys(en));
  const zhKeys = new Set(Object.keys(zh));
  const missingEn = [...zhKeys].filter(key => !enKeys.has(key)).sort();
  const missingZh = [...enKeys].filter(key => !zhKeys.has(key)).sort();
  const errors = [
    missingEn.length ? `en missing: ${missingEn.join(', ')}` : '',
    missingZh.length ? `zh_CN missing: ${missingZh.join(', ')}` : '',
  ].filter(Boolean);
  if (errors.length) throw new Error(`${name}: ${errors.join('; ')}`);
}

describe('locale key parity', () => {
  it('checks extension message keys', () => {
    checkKeyParity('Extension messages', enMessages, zhMessages);
  });
  it('checks in-app dictionary keys', () => {
    checkKeyParity('In-app dictionaries', dict('en'), dict('zh'));
  });
  it('reports missing keys on either side, regardless of order', () => {
    expect(() => checkKeyParity('Example', { b: '', a: '', d: '' }, { c: '', b: '' }))
      .toThrow('Example: en missing: c; zh_CN missing: a, d');
    expect(() => checkKeyParity('Example', { a: '', b: '' }, { b: '', a: '' })).not.toThrow();
  });
});
