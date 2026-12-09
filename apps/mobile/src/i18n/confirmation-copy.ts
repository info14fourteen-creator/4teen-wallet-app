import type { AppLanguageCode } from './index';

const keys = ['Transaction fee', 'crypto, address, wallet...', 'crypto, address, dapp...', 'BUY 4TEEN', 'BUY REVIEW', 'TRANSFER REVIEW', 'Buy Value', 'Estimated Receive'] as const;

const rows: Record<AppLanguageCode, readonly string[]> = {
  en: keys,
  ru: ['Комиссия за транзакцию', 'криптовалюта, адрес, кошелёк...', 'криптовалюта, адрес, dApp...', 'КУПИТЬ 4TEEN', 'ДЕТАЛИ ПОКУПКИ', 'ДЕТАЛИ ПЕРЕВОДА', 'Сумма покупки', 'Вы получите примерно'],
  uz: ['Tranzaksiya komissiyasi', 'kripto, manzil, hamyon...', 'kripto, manzil, dApp...', '4TEEN SOTIB OLISH', 'XARID TAFSILOTLARI', 'O‘TKAZMA TAFSILOTLARI', 'Xarid summasi', 'Taxminiy olinadigan miqdor'],
  tr: ['İşlem ücreti', 'kripto, adres, cüzdan...', 'kripto, adres, dApp...', '4TEEN SATIN AL', 'SATIN ALMA ÖZETİ', 'TRANSFER ÖZETİ', 'Satın alma tutarı', 'Tahmini alınacak miktar'],
  de: ['Transaktionsgebühr', 'Krypto, Adresse, Wallet...', 'Krypto, Adresse, dApp...', '4TEEN KAUFEN', 'KAUFÜBERSICHT', 'TRANSFERÜBERSICHT', 'Kaufbetrag', 'Voraussichtlicher Erhalt'],
  fr: ['Frais de transaction', 'crypto, adresse, portefeuille...', 'crypto, adresse, dApp...', 'ACHETER 4TEEN', 'RÉCAPITULATIF DE L’ACHAT', 'RÉCAPITULATIF DU TRANSFERT', 'Montant de l’achat', 'Montant estimé à recevoir'],
  es: ['Comisión de la transacción', 'cripto, dirección, cartera...', 'cripto, dirección, dApp...', 'COMPRAR 4TEEN', 'RESUMEN DE LA COMPRA', 'RESUMEN DE LA TRANSFERENCIA', 'Importe de la compra', 'Cantidad estimada a recibir'],
  it: ['Commissione di transazione', 'cripto, indirizzo, portafoglio...', 'cripto, indirizzo, dApp...', 'ACQUISTA 4TEEN', 'RIEPILOGO ACQUISTO', 'RIEPILOGO TRASFERIMENTO', 'Importo dell’acquisto', 'Importo stimato in ricezione'],
  pt: ['Taxa de transação', 'cripto, endereço, carteira...', 'cripto, endereço, dApp...', 'COMPRAR 4TEEN', 'RESUMO DA COMPRA', 'RESUMO DA TRANSFERÊNCIA', 'Valor da compra', 'Valor estimado a receber'],
  nl: ['Transactiekosten', 'crypto, adres, wallet...', 'crypto, adres, dApp...', '4TEEN KOPEN', 'AANKOOPOVERZICHT', 'OVERBOEKINGSOVERZICHT', 'Aankoopbedrag', 'Verwachte ontvangst'],
  pl: ['Opłata transakcyjna', 'krypto, adres, portfel...', 'krypto, adres, dApp...', 'KUP 4TEEN', 'PODSUMOWANIE ZAKUPU', 'PODSUMOWANIE PRZELEWU', 'Kwota zakupu', 'Przewidywana kwota do otrzymania'],
  ar: ['رسوم المعاملة', 'عملة رقمية، عنوان، محفظة...', 'عملة رقمية، عنوان، dApp...', 'شراء \u20664TEEN\u2069', 'ملخص الشراء', 'ملخص التحويل', 'مبلغ الشراء', 'المبلغ المتوقع استلامه'],
  hi: ['लेनदेन शुल्क', 'क्रिप्टो, पता, वॉलेट...', 'क्रिप्टो, पता, dApp...', '4TEEN खरीदें', 'खरीद का सारांश', 'ट्रांसफ़र का सारांश', 'खरीद राशि', 'अनुमानित प्राप्त राशि'],
  ja: ['取引手数料', '暗号資産、アドレス、ウォレット...', '暗号資産、アドレス、dApp...', '4TEENを購入', '購入内容の確認', '送金内容の確認', '購入金額', '受取予定数量'],
  'zh-CN': ['交易手续费', '加密货币、地址、钱包...', '加密货币、地址、dApp...', '购买 4TEEN', '购买详情', '转账详情', '购买金额', '预计到账数量'],
  ko: ['거래 수수료', '암호화폐, 주소, 지갑...', '암호화폐, 주소, dApp...', '4TEEN 구매', '구매 내역 확인', '송금 내역 확인', '구매 금액', '예상 수령 수량'],
};

export const CONFIRMATION_COPY = Object.fromEntries(
  Object.entries(rows).map(([language, values]) => [language,
    Object.fromEntries(keys.map((key, index) => [key, values[index]])),
  ]),
);

const unlockDates: Record<AppLanguageCode, string> = {
  en: 'Unlock date', ru: 'Дата разблокировки', uz: 'Qulf ochilish sanasi',
  tr: 'Kilit açılma tarihi', de: 'Freigabedatum', fr: 'Date de déblocage',
  es: 'Fecha de desbloqueo', it: 'Data di sblocco', pt: 'Data de desbloqueio',
  nl: 'Ontgrendeldatum', pl: 'Data odblokowania', ar: 'تاريخ فك القفل',
  hi: 'अनलॉक की तारीख', ja: 'ロック解除日', 'zh-CN': '解锁日期', ko: '잠금 해제일',
};

for (const [language, label] of Object.entries(unlockDates)) {
  Object.assign(CONFIRMATION_COPY[language], {
    'LOCK RELEASE': label.toLocaleUpperCase(language),
    'Lock Release': label,
  });
}

const feeKeys = ['Estimated total fee', 'Resource rental', 'Estimated network fee', 'Spending limit (not a fee)'] as const;
const feeRows: Record<AppLanguageCode, readonly [string, string, string, string]> = {
  en: feeKeys,
  ru: ['Ожидаемая комиссия всего', 'Аренда ресурсов', 'Ожидаемая комиссия сети', 'Лимит расходов (не комиссия)'],
  uz: ['Jami taxminiy komissiya', 'Resurslar ijarasi', 'Tarmoqning taxminiy komissiyasi', 'Xarajat limiti (komissiya emas)'],
  tr: ['Tahmini toplam ücret', 'Kaynak kiralama', 'Tahmini ağ ücreti', 'Harcama limiti (ücret değil)'],
  de: ['Voraussichtliche Gesamtgebühr', 'Ressourcenmiete', 'Voraussichtliche Netzwerkgebühr', 'Ausgabenlimit (keine Gebühr)'],
  fr: ['Total estimé des frais', 'Location de ressources', 'Frais réseau estimés', 'Plafond de dépenses (hors frais)'],
  es: ['Comisión total estimada', 'Alquiler de recursos', 'Comisión de red estimada', 'Límite de gasto (no es un cargo)'],
  it: ['Commissione totale stimata', 'Noleggio risorse', 'Commissione di rete stimata', 'Limite di spesa (non è una commissione)'],
  pt: ['Taxa total estimada', 'Aluguel de recursos', 'Taxa de rede estimada', 'Limite de gastos (não é uma taxa)'],
  nl: ['Geschatte totale kosten', 'Resourcehuur', 'Geschatte netwerkkosten', 'Uitgavenlimiet (geen kosten)'],
  pl: ['Szacowana opłata łączna', 'Wynajem zasobów', 'Szacowana opłata sieciowa', 'Limit wydatków (nie opłata)'],
  ar: ['إجمالي الرسوم المتوقعة', 'استئجار الموارد', 'رسوم الشبكة المتوقعة', 'حد الإنفاق (ليس رسوماً)'],
  hi: ['कुल अनुमानित शुल्क', 'संसाधन किराया', 'अनुमानित नेटवर्क शुल्क', 'खर्च की सीमा (शुल्क नहीं)'],
  ja: ['推定手数料の合計', 'リソースのレンタル', '推定ネットワーク手数料', '支出上限（手数料ではありません）'],
  'zh-CN': ['预计总费用', '资源租赁', '预计网络费', '支出上限（不是费用）'],
  ko: ['예상 총수수료', '리소스 대여', '예상 네트워크 수수료', '지출 한도(수수료 아님)'],
};
for (const [language, labels] of Object.entries(feeRows)) {
  Object.assign(CONFIRMATION_COPY[language], Object.fromEntries(feeKeys.map((key, i) => [key, labels[i]])));
}

const historyKeys = ['Unfinished swap', 'Unfinished transfer', 'Check status'] as const;
const historyRows: Record<AppLanguageCode, readonly [string, string, string]> = {
  en: historyKeys,
  ru: ['Незавершённый обмен', 'Незавершённый перевод', 'Проверить статус'],
  uz: ['Tugallanmagan almashtirish', 'Tugallanmagan o‘tkazma', 'Holatni tekshirish'],
  tr: ['Tamamlanmamış takas', 'Tamamlanmamış transfer', 'Durumu kontrol et'],
  de: ['Nicht abgeschlossener Tausch', 'Nicht abgeschlossene Überweisung', 'Status prüfen'],
  fr: ['Échange non terminé', 'Transfert non terminé', 'Vérifier le statut'],
  es: ['Intercambio sin completar', 'Transferencia sin completar', 'Consultar estado'],
  it: ['Scambio non completato', 'Trasferimento non completato', 'Controlla lo stato'],
  pt: ['Troca não concluída', 'Transferência não concluída', 'Verificar status'],
  nl: ['Onafgeronde swap', 'Onafgeronde overdracht', 'Status controleren'],
  pl: ['Niedokończona wymiana', 'Niedokończony przelew', 'Sprawdź status'],
  ar: ['مبادلة غير مكتملة', 'تحويل غير مكتمل', 'التحقق من الحالة'],
  hi: ['अधूरा स्वैप', 'अधूरा ट्रांसफ़र', 'स्थिति देखें'],
  ja: ['未完了のスワップ', '未完了の送金', '状況を確認'],
  'zh-CN': ['未完成的兑换', '未完成的转账', '查看状态'],
  ko: ['미완료 스왑', '미완료 전송', '상태 확인'],
};
for (const [language, labels] of Object.entries(historyRows)) {
  Object.assign(CONFIRMATION_COPY[language], Object.fromEntries(historyKeys.map((key, i) => [key, labels[i]])));
}

Object.assign(CONFIRMATION_COPY.de, { 'SELECTED WALLET': 'AUSGEWÄHLTE WALLET' });
Object.assign(CONFIRMATION_COPY.hi, { 'SELECTED WALLET': 'चयनित वॉलेट' });
Object.assign(CONFIRMATION_COPY['zh-CN'], { 'SELECTED WALLET': '已选钱包' });
Object.assign(CONFIRMATION_COPY.it, { TO: 'A' });
Object.assign(CONFIRMATION_COPY.nl, { TO: 'NAAR', Asset: 'Activa' });
Object.assign(CONFIRMATION_COPY.nl, { History: 'Historie' });

const pendingAirdrop: Record<AppLanguageCode, readonly [string, string]> = {
  en: ['Not launched', 'Social airdrop'], ru: ['Ещё не запущено', 'Социальный эйрдроп'],
  uz: ['Hali boshlanmagan', 'Ijtimoiy eyrdrop'], tr: ['Henüz başlamadı', 'Sosyal airdrop'],
  de: ['Noch nicht gestartet', 'Social-Airdrop'], fr: ['Pas encore lancé', 'Airdrop social'],
  es: ['Aún no disponible', 'Airdrop social'], it: ['Non ancora attivo', 'Airdrop social'],
  pt: ['Ainda não disponível', 'Airdrop social'], nl: ['Nog niet gestart', 'Sociale airdrop'],
  pl: ['Jeszcze niedostępne', 'Airdrop społecznościowy'], ar: ['لم يبدأ بعد', 'توزيع مجاني اجتماعي'],
  hi: ['अभी शुरू नहीं हुआ', 'सोशल एयरड्रॉप'], ja: ['未開始', 'ソーシャルエアドロップ'],
  'zh-CN': ['尚未开放', '社交空投'], ko: ['아직 시작 전', '소셜 에어드롭'],
};
for (const [language, [status, title]] of Object.entries(pendingAirdrop)) {
  Object.assign(CONFIRMATION_COPY[language], { 'NOT LIVE': status, 'SOCIAL AIRDROP': title });
}

const publicationLabels: Record<AppLanguageCode, readonly [string, string]> = {
  en: ['Referral ID', 'Open {{platform}}'],
  ru: ['Реферальный код', 'Открыть {{platform}}'],
  uz: ['Referal kodi', '{{platform}}ni ochish'],
  tr: ['Referans kodu', '{{platform}} uygulamasını aç'],
  de: ['Empfehlungscode', '{{platform}} öffnen'],
  fr: ['Code de parrainage', 'Ouvrir {{platform}}'],
  es: ['Código de referido', 'Abrir {{platform}}'],
  it: ['Codice referral', 'Apri {{platform}}'],
  pt: ['Código de indicação', 'Abrir {{platform}}'],
  nl: ['Verwijzingscode', '{{platform}} openen'],
  pl: ['Kod polecający', 'Otwórz {{platform}}'],
  ar: ['رمز الإحالة', 'فتح \u2066{{platform}}\u2069'],
  hi: ['रेफ़रल कोड', '{{platform}} खोलें'],
  ja: ['紹介コード', '{{platform}}を開く'],
  'zh-CN': ['推荐码', '打开{{platform}}'],
  ko: ['추천 코드', '{{platform}} 열기'],
};
for (const [language, [referral, open]] of Object.entries(publicationLabels)) {
  Object.assign(CONFIRMATION_COPY[language], { 'Referral ID': referral, 'Open {{platform}}': open });
  for (const brand of ['Telegram', 'Instagram', 'Facebook', 'YouTube', 'X']) {
    CONFIRMATION_COPY[language][brand] = brand;
  }
}
