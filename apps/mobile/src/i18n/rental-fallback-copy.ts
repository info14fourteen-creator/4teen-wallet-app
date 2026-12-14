import type { AppLanguageCode } from './index';

type FeeLabels = readonly [extra: string, total: string];
const labels = {
  en: ['Maximum extra network fee after rental', 'Maximum total fee'],
  ru: ['Максимальная доплата сети после аренды', 'Максимальная общая комиссия'],
  uz: ['Ijaradan keyingi maksimal qo‘shimcha tarmoq komissiyasi', 'Maksimal jami komissiya'],
  tr: ['Kiralama sonrası azami ek ağ ücreti', 'Azami toplam ücret'],
  de: ['Maximale zusätzliche Netzwerkgebühr nach der Miete', 'Maximale Gesamtgebühr'],
  fr: ['Frais réseau supplémentaires maximum après la location', 'Frais totaux maximum'],
  es: ['Comisión de red adicional máxima tras el alquiler', 'Comisión total máxima'],
  it: ['Commissione di rete aggiuntiva massima dopo il noleggio', 'Commissione totale massima'],
  pt: ['Taxa de rede adicional máxima após o aluguel', 'Taxa total máxima'],
  nl: ['Maximale extra netwerkkosten na huur', 'Maximale totale kosten'],
  pl: ['Maksymalna dodatkowa opłata sieciowa po wynajmie', 'Maksymalna opłata łączna'],
  ar: ['الحد الأقصى لرسوم الشبكة الإضافية بعد الاستئجار', 'الحد الأقصى لإجمالي الرسوم'],
  hi: ['किराये के बाद अधिकतम अतिरिक्त नेटवर्क शुल्क', 'अधिकतम कुल शुल्क'],
  ja: ['レンタル後の追加ネットワーク手数料の上限', '手数料合計の上限'],
  'zh-CN': ['租用资源后的额外网络费用上限', '总费用上限'],
  ko: ['임대 후 추가 네트워크 수수료 상한', '총 수수료 상한'],
} as const satisfies Record<AppLanguageCode, FeeLabels>;

export const RENTAL_FALLBACK_COPY = Object.fromEntries(
  Object.entries(labels).map(([language, [extra, total]]) => [language, {
    [labels.en[0]]: extra,
    [labels.en[1]]: total,
  }]),
);
