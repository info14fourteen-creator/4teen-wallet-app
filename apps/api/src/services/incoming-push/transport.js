const messages = {
  en: 'A transfer arrived.', ru: 'Поступил перевод.', uz: 'O‘tkazma kelib tushdi.', tr: 'Bir transfer geldi.',
  de: 'Eine Überweisung ist eingegangen.', fr: 'Un transfert est arrivé.', es: 'Ha llegado una transferencia.',
  it: 'È arrivato un trasferimento.', pt: 'Uma transferência foi recebida.', nl: 'Er is een overdracht ontvangen.',
  pl: 'Otrzymano przelew.', ar: 'وصل تحويل.', hi: 'एक ट्रांसफ़र प्राप्त हुआ।', ja: '送金が届きました。',
  'zh-CN': '收到一笔转账。', ko: '이체가 도착했습니다.',
};
const operationMessages = {
  en: ['Operation confirmed.', 'Operation failed.'],
  ru: ['Операция подтверждена.', 'Операция не выполнена.'],
  uz: ['Amal tasdiqlandi.', 'Amal bajarilmadi.'],
  tr: ['İşlem onaylandı.', 'İşlem başarısız oldu.'],
  de: ['Vorgang bestätigt.', 'Vorgang fehlgeschlagen.'],
  fr: ['Opération confirmée.', 'L’opération a échoué.'],
  es: ['Operación confirmada.', 'La operación falló.'],
  it: ['Operazione confermata.', 'Operazione non riuscita.'],
  pt: ['Operação confirmada.', 'A operação falhou.'],
  nl: ['Bewerking bevestigd.', 'Bewerking mislukt.'],
  pl: ['Operacja potwierdzona.', 'Operacja nie powiodła się.'],
  ar: ['تم تأكيد العملية.', 'فشلت العملية.'],
  hi: ['कार्रवाई की पुष्टि हो गई।', 'कार्रवाई विफल रही।'],
  ja: ['操作が確認されました。', '操作に失敗しました。'],
  'zh-CN': ['操作已确认。', '操作失败。'],
  ko: ['작업이 확인되었습니다.', '작업이 실패했습니다.'],
};
const channelId = 'incoming-transfers';
const permanentErrors = new Set(['DeviceNotRegistered', 'MessageTooBig']);
function createExpoRequest(accessToken) {
  return async (path, payload) => {
    const response = await fetch('https://exp.host/--/api/v2/push/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json',
        ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {}) },
      signal: AbortSignal.timeout(10_000), body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error('Expo push HTTP ' + response.status);
    return response.json();
  };
}
async function deliver(repo, job, request) {
  const reject = error => permanentErrors.has(error) ? repo.finish(job, error) : repo.retry(job);
  if (job.ticket) {
    const payload = await request('getReceipts', { ids: [job.ticket] });
    const receipt = payload?.data?.[job.ticket];
    if (receipt?.status === 'ok') return repo.finish(job);
    return reject(receipt?.details?.error);
  }
  const outgoing = job.data?.type === 'success' || job.data?.type === 'error';
  const locale = typeof job.locale === 'string' && Object.hasOwn(messages, job.locale) ? job.locale : 'en';
  const response = await request('send', {
    to: job.token, title: '4TEEN', channelId,
    body: outgoing ? operationMessages[locale][Number(job.data.type === 'error')] : messages[locale],
    priority: 'high', ttl: 3600, collapseId: job.tag, tag: job.tag,
    data: { kind: outgoing ? 'outgoing-operation' : 'incoming-transfer', id: job.tag },
  });
  const ticket = Array.isArray(response?.data) ? response.data[0] : response?.data;
  if (ticket?.status === 'ok' && typeof ticket.id === 'string' && ticket.id) return repo.ticket(job, ticket.id);
  return reject(ticket?.details?.error);
}
module.exports = { createExpoRequest, deliver };
