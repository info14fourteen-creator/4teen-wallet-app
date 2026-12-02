export const TRANSFER_STATUS_KEYS = [
  '{{token}} sent. It will appear in history shortly.',
  'Transfer submitted. Confirmation is pending; check history before sending again.',
  'Transfer failed on-chain. Check history before retrying.',
  'Transaction broadcast failed.',
] as const;

function slice(values: [string, string, string, string]) {
  return Object.fromEntries(TRANSFER_STATUS_KEYS.map((key, index) => [key, values[index]]));
}

export const TRANSFER_STATUS_SLICES: Record<string, Record<string, string>> = {
  ru: slice(['{{token}} отправлен. Скоро он появится в истории.', 'Перевод отправлен. Подтверждение ожидается; проверьте историю перед повторной отправкой.', 'Перевод не выполнен в сети. Проверьте историю перед повторной попыткой.', 'Не удалось отправить транзакцию в сеть.']),
  uz: slice(['{{token}} yuborildi. Tez orada tarixda ko‘rinadi.', 'O‘tkazma yuborildi. Tasdiqlanishi kutilmoqda; qayta yuborishdan oldin tarixni tekshiring.', 'O‘tkazma tarmoqda bajarilmadi. Qayta urinishdan oldin tarixni tekshiring.', 'Tranzaksiyani tarmoqqa yuborib bo‘lmadi.']),
  tr: slice(['{{token}} gönderildi. Kısa süre içinde geçmişte görünecek.', 'Transfer gönderildi. Onay bekleniyor; yeniden göndermeden önce geçmişi kontrol edin.', 'Transfer zincirde başarısız oldu. Yeniden denemeden önce geçmişi kontrol edin.', 'İşlem ağa gönderilemedi.']),
  de: slice(['{{token}} gesendet. Der Eintrag erscheint bald im Verlauf.', 'Überweisung gesendet. Bestätigung steht aus; prüfen Sie vor einem erneuten Senden den Verlauf.', 'Überweisung in der Blockchain fehlgeschlagen. Prüfen Sie vor einem erneuten Versuch den Verlauf.', 'Transaktion konnte nicht an das Netzwerk gesendet werden.']),
  fr: slice(['{{token}} envoyé. L’opération apparaîtra bientôt dans l’historique.', 'Transfert envoyé. Confirmation en attente ; vérifiez l’historique avant de renvoyer.', 'Le transfert a échoué sur la blockchain. Vérifiez l’historique avant de réessayer.', 'Impossible de diffuser la transaction sur le réseau.']),
  es: slice(['{{token}} enviado. Pronto aparecerá en el historial.', 'Transferencia enviada. Confirmación pendiente; revisa el historial antes de volver a enviarla.', 'La transferencia falló en la cadena. Revisa el historial antes de reintentarlo.', 'No se pudo transmitir la transacción a la red.']),
  it: slice(['{{token}} inviato. Apparirà presto nella cronologia.', 'Trasferimento inviato. Conferma in attesa; controlla la cronologia prima di inviare di nuovo.', 'Trasferimento non riuscito sulla blockchain. Controlla la cronologia prima di riprovare.', 'Impossibile inviare la transazione alla rete.']),
  pt: slice(['{{token}} enviado. Em breve aparecerá no histórico.', 'Transferência enviada. Confirmação pendente; verifique o histórico antes de enviar novamente.', 'A transferência falhou na blockchain. Verifique o histórico antes de tentar de novo.', 'Não foi possível transmitir a transação à rede.']),
  nl: slice(['{{token}} verzonden. De transactie verschijnt binnenkort in de geschiedenis.', 'Overboeking verzonden. Bevestiging in afwachting; controleer de geschiedenis voordat u opnieuw verzendt.', 'Overboeking mislukt op de blockchain. Controleer de geschiedenis voordat u opnieuw probeert.', 'Transactie kon niet naar het netwerk worden verzonden.']),
  pl: slice(['Wysłano {{token}}. Wkrótce pojawi się w historii.', 'Przelew wysłany. Trwa oczekiwanie na potwierdzenie; sprawdź historię przed ponownym wysłaniem.', 'Przelew nie powiódł się w sieci. Sprawdź historię przed ponowną próbą.', 'Nie udało się przesłać transakcji do sieci.']),
  ar: slice(['تم إرسال {{token}}. ستظهر العملية قريبًا في السجل.', 'تم إرسال التحويل. التأكيد قيد الانتظار؛ تحقّق من السجل قبل إعادة الإرسال.', 'فشل التحويل على الشبكة. تحقّق من السجل قبل إعادة المحاولة.', 'تعذّر بث المعاملة إلى الشبكة.']),
  hi: slice(['{{token}} भेज दिया गया है। यह जल्द ही इतिहास में दिखाई देगा।', 'ट्रांसफ़र भेज दिया गया है। पुष्टि लंबित है; दोबारा भेजने से पहले इतिहास जाँचें।', 'ब्लॉकचेन पर ट्रांसफ़र विफल रहा। दोबारा प्रयास करने से पहले इतिहास जाँचें।', 'ट्रांज़ैक्शन नेटवर्क पर प्रसारित नहीं हो सका।']),
  ja: slice(['{{token}} を送信しました。まもなく履歴に表示されます。', '送金を送信しました。確認待ちです。再送信する前に履歴を確認してください。', 'ブロックチェーン上で送金に失敗しました。再試行する前に履歴を確認してください。', '取引をネットワークに送信できませんでした。']),
  'zh-CN': slice(['{{token}} 已发送，稍后会显示在历史记录中。', '转账已提交，正在等待确认；再次发送前请检查历史记录。', '转账在链上失败。重试前请检查历史记录。', '无法将交易广播到网络。']),
  ko: slice(['{{token}} 전송됨. 곧 내역에 표시됩니다.', '전송을 제출했습니다. 확인 대기 중입니다. 다시 보내기 전에 내역을 확인하세요.', '블록체인에서 전송에 실패했습니다. 다시 시도하기 전에 내역을 확인하세요.', '거래를 네트워크에 전파하지 못했습니다.']),
};
