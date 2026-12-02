const KEYS = [
  '{{token}} sent. It will appear in history shortly.',
  'Swap confirmed. {{token}} will appear in your wallet shortly.',
  'Direct buy transaction sent.',
  'Liquidity trigger sent: {{tx}}',
  'Ambassador registered: {{slug}}',
  'Withdrawal sent: {{tx}}',
] as const;

function slice(values: [string, string, string, string, string, string]) {
  return Object.fromEntries(KEYS.map((key, index) => [key, values[index]]));
}

export const TRANSACTION_SUCCESS_SLICES: Record<string, Record<string, string>> = {
  ru: slice(['{{token}} отправлен. Скоро появится в истории.', 'Обмен подтверждён. {{token}} скоро появится в кошельке.', 'Транзакция прямой покупки отправлена.', 'Операция ликвидности отправлена: {{tx}}', 'Амбассадор зарегистрирован: {{slug}}', 'Вывод отправлен: {{tx}}']),
  uz: slice(['{{token}} yuborildi. Tez orada tarixda ko‘rinadi.', 'Almashuv tasdiqlandi. {{token}} tez orada hamyonda ko‘rinadi.', 'To‘g‘ridan-to‘g‘ri xarid tranzaksiyasi yuborildi.', 'Likvidlik amali yuborildi: {{tx}}', 'Elchi ro‘yxatdan o‘tdi: {{slug}}', 'Yechib olish yuborildi: {{tx}}']),
  tr: slice(['{{token}} gönderildi. Yakında geçmişte görünecek.', 'Takas onaylandı. {{token}} yakında cüzdanınızda görünecek.', 'Doğrudan alım işlemi gönderildi.', 'Likidite işlemi gönderildi: {{tx}}', 'Elçi kaydedildi: {{slug}}', 'Çekim gönderildi: {{tx}}']),
  de: slice(['{{token}} gesendet. Bald im Verlauf sichtbar.', 'Swap bestätigt. {{token}} erscheint bald in Ihrer Wallet.', 'Direktkauf-Transaktion gesendet.', 'Liquiditätsaktion gesendet: {{tx}}', 'Botschafter registriert: {{slug}}', 'Auszahlung gesendet: {{tx}}']),
  fr: slice(['{{token}} envoyé. Bientôt visible dans l’historique.', 'Échange confirmé. {{token}} apparaîtra bientôt dans votre portefeuille.', 'Transaction d’achat direct envoyée.', 'Opération de liquidité envoyée : {{tx}}', 'Ambassadeur inscrit : {{slug}}', 'Retrait envoyé : {{tx}}']),
  es: slice(['{{token}} enviado. Pronto aparecerá en el historial.', 'Intercambio confirmado. {{token}} aparecerá pronto en tu cartera.', 'Transacción de compra directa enviada.', 'Operación de liquidez enviada: {{tx}}', 'Embajador registrado: {{slug}}', 'Retiro enviado: {{tx}}']),
  it: slice(['{{token}} inviato. Apparirà presto nella cronologia.', 'Scambio confermato. {{token}} apparirà presto nel portafoglio.', 'Transazione di acquisto diretto inviata.', 'Operazione di liquidità inviata: {{tx}}', 'Ambasciatore registrato: {{slug}}', 'Prelievo inviato: {{tx}}']),
  pt: slice(['{{token}} enviado. Em breve aparecerá no histórico.', 'Troca confirmada. {{token}} aparecerá em breve na carteira.', 'Transação de compra direta enviada.', 'Operação de liquidez enviada: {{tx}}', 'Embaixador registrado: {{slug}}', 'Saque enviado: {{tx}}']),
  nl: slice(['{{token}} verzonden. Binnenkort zichtbaar in de geschiedenis.', 'Swap bevestigd. {{token}} verschijnt binnenkort in uw wallet.', 'Directe aankooptransactie verzonden.', 'Liquiditeitsactie verzonden: {{tx}}', 'Ambassadeur geregistreerd: {{slug}}', 'Opname verzonden: {{tx}}']),
  pl: slice(['Wysłano {{token}}. Wkrótce pojawi się w historii.', 'Swap potwierdzony. {{token}} wkrótce pojawi się w portfelu.', 'Wysłano transakcję bezpośredniego zakupu.', 'Wysłano operację płynności: {{tx}}', 'Zarejestrowano ambasadora: {{slug}}', 'Wysłano wypłatę: {{tx}}']),
  ar: slice(['تم إرسال {{token}}. ستظهر قريبًا في السجل.', 'تم تأكيد المبادلة. ستظهر {{token}} قريبًا في محفظتك.', 'تم إرسال معاملة الشراء المباشر.', 'تم إرسال عملية السيولة: {{tx}}', 'تم تسجيل السفير: {{slug}}', 'تم إرسال السحب: {{tx}}']),
  hi: slice(['{{token}} भेज दिया गया है। जल्द ही इतिहास में दिखेगा।', 'स्वैप की पुष्टि हो गई। {{token}} जल्द ही वॉलेट में दिखेगा।', 'सीधी खरीद का लेन-देन भेज दिया गया है।', 'लिक्विडिटी ऑपरेशन भेजा गया: {{tx}}', 'एंबेसडर पंजीकृत: {{slug}}', 'निकासी भेजी गई: {{tx}}']),
  ja: slice(['{{token}} を送信しました。まもなく履歴に表示されます。', 'スワップを確認しました。{{token}} はまもなくウォレットに表示されます。', '直接購入の取引を送信しました。', '流動性操作を送信しました: {{tx}}', 'アンバサダーを登録しました: {{slug}}', '出金を送信しました: {{tx}}']),
  'zh-CN': slice(['{{token}} 已发送，稍后显示在历史记录中。', '兑换已确认，{{token}} 稍后会显示在钱包中。', '直接购买交易已发送。', '流动性操作已发送：{{tx}}', '大使已注册：{{slug}}', '提现已发送：{{tx}}']),
  ko: slice(['{{token}} 전송됨. 곧 내역에 표시됩니다.', '스왑 확인됨. {{token}}이 곧 지갑에 표시됩니다.', '직접 구매 거래를 전송했습니다.', '유동성 작업 전송됨: {{tx}}', '앰배서더 등록됨: {{slug}}', '출금 전송됨: {{tx}}']),
};
