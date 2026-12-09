const messages = {
  en: 'A transfer arrived.', ru: 'Поступил перевод.', uz: 'O‘tkazma kelib tushdi.', tr: 'Bir transfer geldi.',
  de: 'Eine Überweisung ist eingegangen.', fr: 'Un transfert est arrivé.', es: 'Ha llegado una transferencia.',
  it: 'È arrivato un trasferimento.', pt: 'Uma transferência foi recebida.', nl: 'Er is een overdracht ontvangen.',
  pl: 'Otrzymano przelew.', ar: 'وصل تحويل.', hi: 'एक ट्रांसफ़र प्राप्त हुआ।', ja: '送金が届きました。',
  'zh-CN': '收到一笔转账。', ko: '이체가 도착했습니다.',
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
  const response = await request('send', {
    to: job.token, title: '4TEEN', body: messages[job.locale] ?? messages.en, channelId,
    priority: 'high', ttl: 3600, collapseId: job.tag, tag: job.tag, data: { kind: 'incoming-transfer', id: job.tag },
  });
  const ticket = Array.isArray(response?.data) ? response.data[0] : response?.data;
  if (ticket?.status === 'ok' && typeof ticket.id === 'string' && ticket.id) return repo.ticket(job, ticket.id);
  return reject(ticket?.details?.error);
}
module.exports = { createExpoRequest, deliver };
