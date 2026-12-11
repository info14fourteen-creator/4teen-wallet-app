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
const cancellationKeys = [
  'Cancel operation',
  'Operation canceled. Nothing else will be sent.',
  'This transaction was already signed or sent. It cannot be canceled. Check its status.',
  'We cannot verify the operation yet. Nothing was canceled. Check its status before trying again.',
  'Cancel this operation? Any confirmed token approval or rental payment will stay on the network.',
] as const;
const cancellationCopy: Record<AppLanguageCode, readonly [string, string, string, string, string]> = {
  en: cancellationKeys,
  ru: ['Отменить операцию', 'Операция отменена. Больше ничего не будет отправлено.', 'Транзакция уже подписана или отправлена. Отменить её нельзя. Проверьте статус.', 'Пока не удалось проверить операцию. Ничего не отменено. Проверьте статус перед повторной попыткой.', 'Отменить операцию? Подтверждённое разрешение на токены или платёж за аренду останутся в сети.'],
  uz: ['Amalni bekor qilish', 'Amal bekor qilindi. Boshqa hech narsa yuborilmaydi.', 'Tranzaksiya allaqachon imzolangan yoki yuborilgan. Uni bekor qilib bo‘lmaydi. Holatini tekshiring.', 'Amalni hozircha tekshirib bo‘lmadi. Hech narsa bekor qilinmadi. Qayta urinishdan oldin holatini tekshiring.', 'Amalni bekor qilasizmi? Tasdiqlangan token ruxsati yoki ijara to‘lovi tarmoqda qoladi.'],
  tr: ['İşlemi iptal et', 'İşlem iptal edildi. Başka bir şey gönderilmeyecek.', 'Bu işlem zaten imzalandı veya gönderildi. İptal edilemez. Durumunu kontrol edin.', 'İşlem henüz doğrulanamadı. Hiçbir şey iptal edilmedi. Tekrar denemeden önce durumu kontrol edin.', 'İşlem iptal edilsin mi? Onaylanmış token izni veya kiralama ödemesi ağda kalır.'],
  de: ['Vorgang abbrechen', 'Vorgang abgebrochen. Es wird nichts mehr gesendet.', 'Diese Transaktion wurde bereits signiert oder gesendet. Sie kann nicht abgebrochen werden. Prüfen Sie den Status.', 'Der Vorgang konnte noch nicht überprüft werden. Es wurde nichts abgebrochen. Prüfen Sie den Status vor einem erneuten Versuch.', 'Vorgang abbrechen? Eine bestätigte Token-Freigabe oder Mietzahlung bleibt im Netzwerk bestehen.'],
  fr: ['Annuler l’opération', 'Opération annulée. Aucun autre envoi ne sera effectué.', 'Cette transaction a déjà été signée ou envoyée. Elle ne peut pas être annulée. Vérifiez son statut.', 'L’opération ne peut pas encore être vérifiée. Rien n’a été annulé. Vérifiez son statut avant de réessayer.', 'Annuler cette opération ? Toute autorisation de jetons ou tout paiement de location confirmé restera sur le réseau.'],
  es: ['Cancelar operación', 'Operación cancelada. No se enviará nada más.', 'Esta transacción ya se firmó o se envió. No se puede cancelar. Consulta su estado.', 'Aún no podemos verificar la operación. No se ha cancelado nada. Consulta su estado antes de volver a intentarlo.', '¿Cancelar esta operación? Cualquier autorización de tokens o pago de alquiler ya confirmado permanecerá en la red.'],
  it: ['Annulla operazione', 'Operazione annullata. Non verrà inviato altro.', 'La transazione è già stata firmata o inviata. Non può essere annullata. Controlla lo stato.', 'Non possiamo ancora verificare l’operazione. Non è stato annullato nulla. Controlla lo stato prima di riprovare.', 'Annullare questa operazione? Le autorizzazioni dei token e i pagamenti del noleggio già confermati resteranno sulla rete.'],
  pt: ['Cancelar operação', 'Operação cancelada. Nada mais será enviado.', 'Esta transação já foi assinada ou enviada. Não é possível cancelá-la. Verifique o status.', 'Ainda não foi possível verificar a operação. Nada foi cancelado. Verifique o status antes de tentar novamente.', 'Cancelar esta operação? Qualquer autorização de token ou pagamento de aluguel já confirmado permanecerá na rede.'],
  nl: ['Bewerking annuleren', 'Bewerking geannuleerd. Er wordt niets meer verzonden.', 'Deze transactie is al ondertekend of verzonden en kan niet worden geannuleerd. Controleer de status.', 'De bewerking kan nog niet worden geverifieerd. Er is niets geannuleerd. Controleer de status voordat je het opnieuw probeert.', 'Deze bewerking annuleren? Bevestigde tokentoestemmingen en huurbetalingen blijven op het netwerk staan.'],
  pl: ['Anuluj operację', 'Operacja anulowana. Nic więcej nie zostanie wysłane.', 'Ta transakcja została już podpisana lub wysłana. Nie można jej anulować. Sprawdź jej status.', 'Nie można jeszcze zweryfikować operacji. Niczego nie anulowano. Przed ponowną próbą sprawdź status.', 'Anulować operację? Potwierdzone zezwolenia na tokeny i płatności za wynajem pozostaną w sieci.'],
  ar: ['إلغاء العملية', 'أُلغيت العملية. لن يتم إرسال أي شيء آخر.', 'تم توقيع هذه المعاملة أو إرسالها بالفعل. لا يمكن إلغاؤها. تحقق من حالتها.', 'لا يمكن التحقق من العملية بعد. لم يُلغَ أي شيء. تحقق من حالتها قبل إعادة المحاولة.', 'هل تريد إلغاء العملية؟ ستبقى أي موافقة مؤكدة على استخدام الرموز أو دفعة إيجار مؤكدة مسجلة في الشبكة.'],
  hi: ['कार्रवाई रद्द करें', 'कार्रवाई रद्द कर दी गई। अब कुछ और नहीं भेजा जाएगा।', 'इस लेन-देन पर पहले ही हस्ताक्षर हो चुके हैं या इसे भेजा जा चुका है। इसे रद्द नहीं किया जा सकता। इसकी स्थिति देखें।', 'अभी कार्रवाई की पुष्टि नहीं हो सकी। कुछ भी रद्द नहीं हुआ है। फिर से कोशिश करने से पहले स्थिति देखें।', 'क्या यह कार्रवाई रद्द करें? पहले से पुष्टि की गई टोकन अनुमति या किराये का भुगतान नेटवर्क पर दर्ज रहेगा।'],
  ja: ['操作をキャンセル', '操作をキャンセルしました。これ以上は送信されません。', 'この取引は署名済み、または送信済みのため、キャンセルできません。状況を確認してください。', '操作の状態をまだ確認できません。キャンセルは行われていません。再試行する前に状況を確認してください。', 'この操作をキャンセルしますか？確認済みのトークン承認やレンタル料金の支払いはネットワークに残ります。'],
  'zh-CN': ['取消操作', '操作已取消，不会再发送任何内容。', '该交易已签名或已发送，无法取消。请查看状态。', '暂时无法核实该操作，未取消任何内容。请先查看状态，再重试。', '要取消此操作吗？已确认的代币授权或租赁付款仍会保留在链上。'],
  ko: ['작업 취소', '작업이 취소되었습니다. 더 이상 전송되지 않습니다.', '이미 서명되었거나 전송된 거래라서 취소할 수 없습니다. 상태를 확인하세요.', '아직 작업을 확인할 수 없습니다. 취소된 내용은 없습니다. 다시 시도하기 전에 상태를 확인하세요.', '이 작업을 취소할까요? 확정된 토큰 승인이나 대여 결제는 네트워크에 그대로 남습니다.'],
};
for (const [language, labels] of Object.entries(cancellationCopy)) {
  Object.assign(CONFIRMATION_COPY[language], Object.fromEntries(cancellationKeys.map((key, i) => [key, labels[i]])));
}

const recoveryKeys = ['The operation was not sent.', 'Liquidity has already been triggered today (UTC).'] as const;
const recoveryCopy: Record<AppLanguageCode, readonly [string, string]> = {
  en: recoveryKeys,
  ru: ['Операция не была отправлена.', 'Ликвидность уже запущена сегодня (по UTC).'],
  uz: ['Amal yuborilmadi.', 'Likvidlik bugun (UTC bo‘yicha) allaqachon ishga tushirilgan.'],
  tr: ['İşlem gönderilmedi.', 'Likidite bugün (UTC) zaten tetiklendi.'],
  de: ['Der Vorgang wurde nicht gesendet.', 'Die Liquidität wurde heute (UTC) bereits ausgelöst.'],
  fr: ['L’opération n’a pas été envoyée.', 'La liquidité a déjà été déclenchée aujourd’hui (UTC).'],
  es: ['La operación no se envió.', 'La liquidez ya se activó hoy (UTC).'],
  it: ['L’operazione non è stata inviata.', 'La liquidità è già stata attivata oggi (UTC).'],
  pt: ['A operação não foi enviada.', 'A liquidez já foi acionada hoje (UTC).'],
  nl: ['De bewerking is niet verzonden.', 'De liquiditeit is vandaag (UTC) al geactiveerd.'],
  pl: ['Operacja nie została wysłana.', 'Płynność została już dziś uruchomiona (UTC).'],
  ar: ['لم تُرسل العملية.', 'تم تفعيل السيولة اليوم بالفعل (بتوقيت UTC).'],
  hi: ['कार्रवाई नहीं भेजी गई।', 'लिक्विडिटी आज (UTC) पहले ही सक्रिय की जा चुकी है।'],
  ja: ['操作は送信されませんでした。', '本日（UTC）の流動性処理はすでに実行されています。'],
  'zh-CN': ['操作未发送。', '今天（UTC）已触发流动性操作。'],
  ko: ['작업이 전송되지 않았습니다.', '오늘(UTC)은 이미 유동성 처리가 실행되었습니다.'],
};
for (const [language, labels] of Object.entries(recoveryCopy)) {
  Object.assign(CONFIRMATION_COPY[language], Object.fromEntries(recoveryKeys.map((key, i) => [key, labels[i]])));
}

const swapCancellationKeys = [
  'Swap cancelled. The original rental remains for reconciliation.',
  'Swap cancelled.',
  'Swap stopped. Checking transactions already submitted.',
  'You can stop remaining steps. Already submitted transactions cannot be recalled.',
  'Keep waiting',
  'Swap cancelled. The original rental payment is recorded.',
  'The previous swap cannot be closed yet. Check its status first.',
] as const;

const swapCancellationCopy: Record<AppLanguageCode, readonly [string, string, string, string, string, string, string]> = {
  en: swapCancellationKeys,
  ru: ['Обмен отменён. Исходный заказ на аренду сохранён для сверки.', 'Обмен отменён.',
    'Обмен остановлен. Проверяем уже отправленные транзакции.',
    'Можно остановить оставшиеся шаги. Уже отправленные транзакции нельзя отозвать.', 'Продолжить ожидание',
    'Обмен отменён. Оплата исходной аренды зафиксирована.', 'Предыдущий обмен пока нельзя закрыть. Сначала проверьте его статус.'],
  uz: ['Almashtirish bekor qilindi. Dastlabki ijara buyurtmasi tekshirish uchun saqlandi.', 'Almashtirish bekor qilindi.',
    'Almashtirish to‘xtatildi. Yuborilgan tranzaksiyalar tekshirilmoqda.',
    'Qolgan bosqichlarni to‘xtatish mumkin. Yuborilgan tranzaksiyalarni qaytarib bo‘lmaydi.', 'Kutishda davom etish',
    'Almashtirish bekor qilindi. Dastlabki ijara to‘lovi qayd etildi.', 'Avvalgi almashtirishni hozircha yopib bo‘lmaydi. Avval holatini tekshiring.'],
  tr: ['Takas iptal edildi. İlk kiralama kaydı mutabakat için saklandı.', 'Takas iptal edildi.',
    'Takas durduruldu. Gönderilen işlemler kontrol ediliyor.',
    'Kalan adımları durdurabilirsiniz. Gönderilen işlemler geri alınamaz.', 'Beklemeye devam et',
    'Takas iptal edildi. İlk kiralama ödemesi kayda alındı.', 'Önceki takas henüz kapatılamaz. Önce durumunu kontrol edin.'],
  de: ['Tausch abgebrochen. Der ursprüngliche Mietauftrag bleibt zur Klärung erhalten.', 'Tausch abgebrochen.',
    'Tausch gestoppt. Bereits gesendete Transaktionen werden geprüft.',
    'Sie können die restlichen Schritte stoppen. Gesendete Transaktionen lassen sich nicht zurückrufen.', 'Weiter warten',
    'Tausch abgebrochen. Die ursprüngliche Mietzahlung ist erfasst.', 'Der vorherige Tausch lässt sich noch nicht abschließen. Prüfen Sie zuerst den Status.'],
  fr: ['Échange annulé. La location initiale est conservée pour vérification.', 'Échange annulé.',
    'Échange arrêté. Vérification des transactions déjà envoyées.',
    'Vous pouvez arrêter les étapes restantes. Les transactions déjà envoyées ne peuvent pas être annulées.', 'Continuer à attendre',
    'Échange annulé. Le paiement de la location initiale est enregistré.', 'L’échange précédent ne peut pas encore être clôturé. Vérifiez d’abord son statut.'],
  es: ['Intercambio cancelado. Se conserva el alquiler original para su conciliación.', 'Intercambio cancelado.',
    'Intercambio detenido. Se están comprobando las transacciones ya enviadas.',
    'Puedes detener los pasos restantes. Las transacciones ya enviadas no se pueden revertir.', 'Seguir esperando',
    'Intercambio cancelado. El pago del alquiler original quedó registrado.', 'El intercambio anterior aún no se puede cerrar. Consulta primero su estado.'],
  it: ['Scambio annullato. Il noleggio originale resta registrato per la riconciliazione.', 'Scambio annullato.',
    'Scambio interrotto. Verifica delle transazioni già inviate.',
    'Puoi interrompere i passaggi rimanenti. Le transazioni già inviate non si possono revocare.', 'Continua ad attendere',
    'Scambio annullato. Il pagamento del noleggio originale è registrato.', 'Non puoi ancora chiudere lo scambio precedente. Controlla prima lo stato.'],
  pt: ['Troca cancelada. O aluguel original fica registrado para conciliação.', 'Troca cancelada.',
    'Troca interrompida. Verificando as transações já enviadas.',
    'Você pode interromper as etapas restantes. Transações já enviadas não podem ser desfeitas.', 'Continuar esperando',
    'Troca cancelada. O pagamento do aluguel original foi registrado.', 'A troca anterior ainda não pode ser encerrada. Verifique o status primeiro.'],
  nl: ['Swap geannuleerd. De oorspronkelijke huur blijft bewaard voor controle.', 'Swap geannuleerd.',
    'Swap gestopt. Reeds verzonden transacties worden gecontroleerd.',
    'Je kunt de resterende stappen stoppen. Verzonden transacties kun je niet intrekken.', 'Blijven wachten',
    'Swap geannuleerd. De oorspronkelijke huurbetaling is vastgelegd.', 'De vorige swap kan nog niet worden afgesloten. Controleer eerst de status.'],
  pl: ['Wymiana anulowana. Zachowano pierwotne zlecenie wynajmu do rozliczenia.', 'Wymiana anulowana.',
    'Wymiana zatrzymana. Trwa sprawdzanie wysłanych transakcji.',
    'Możesz zatrzymać pozostałe kroki. Wysłanych transakcji nie można cofnąć.', 'Czekaj dalej',
    'Wymiana anulowana. Pierwotna płatność za wynajem została zarejestrowana.', 'Poprzedniej wymiany nie można jeszcze zamknąć. Najpierw sprawdź jej status.'],
  ar: ['أُلغيت المبادلة. حُفظ طلب الاستئجار الأصلي للمطابقة.', 'أُلغيت المبادلة.',
    'توقفت المبادلة. جارٍ التحقق من المعاملات المرسلة.',
    'يمكنك إيقاف الخطوات المتبقية. لا يمكن التراجع عن المعاملات المرسلة.', 'متابعة الانتظار',
    'أُلغيت المبادلة. سُجّلت دفعة الاستئجار الأصلية.', 'لا يمكن إغلاق المبادلة السابقة بعد. تحقق من حالتها أولاً.'],
  hi: ['स्वैप रद्द हुआ। मूल किराये का रिकॉर्ड मिलान के लिए रखा गया है।', 'स्वैप रद्द हुआ।',
    'स्वैप रोक दिया गया। भेजे जा चुके लेनदेन की जाँच हो रही है।',
    'आप बाकी चरण रोक सकते हैं। भेजे जा चुके लेनदेन वापस नहीं लिए जा सकते।', 'इंतज़ार जारी रखें',
    'स्वैप रद्द हुआ। मूल किराये का भुगतान दर्ज है।', 'पिछला स्वैप अभी बंद नहीं किया जा सकता। पहले उसकी स्थिति देखें।'],
  ja: ['スワップをキャンセルしました。元のレンタル注文は照合のため保持されます。', 'スワップをキャンセルしました。',
    'スワップを停止しました。送信済みの取引を確認しています。',
    '残りの手順は停止できます。送信済みの取引は取り消せません。', '待機を続ける',
    'スワップをキャンセルしました。元のレンタル料金の支払いは記録されています。', '前回のスワップはまだ終了できません。先に状況を確認してください。'],
  'zh-CN': ['兑换已取消。原租赁订单将保留以供核对。', '兑换已取消。',
    '兑换已停止，正在核查已提交的交易。',
    '可以停止剩余步骤。已提交的交易无法撤回。', '继续等待',
    '兑换已取消。原租赁付款已记录。', '暂时无法关闭上一次兑换。请先查看状态。'],
  ko: ['스왑이 취소되었습니다. 원래 대여 주문은 대조를 위해 보관됩니다.', '스왑이 취소되었습니다.',
    '스왑이 중단되었습니다. 이미 제출한 거래를 확인 중입니다.',
    '남은 단계는 중단할 수 있습니다. 이미 제출한 거래는 취소할 수 없습니다.', '계속 기다리기',
    '스왑이 취소되었습니다. 원래 대여 결제 내역은 기록되어 있습니다.', '이전 스왑은 아직 종료할 수 없습니다. 먼저 상태를 확인하세요.'],
};
export const SWAP_CANCELLATION_COPY = Object.fromEntries(
  Object.entries(swapCancellationCopy).map(([language, labels]) =>
    [language, Object.fromEntries(swapCancellationKeys.map((key, i) => [key, labels[i]]))]),
);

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
