import { summarize, dealFigures, documentReminder, monthOf, dealPaymentDate, dealFollowUpReasons, dealListBuckets } from './finance.mjs';

const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
const rub = value => `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits:2 }).format(Number(value) || 0)} ₽`;
const prettyDate = value => value ? new Date(`${value}T12:00:00`).toLocaleDateString('ru-RU') : '—';
const monthName = value => value ? new Date(`${value}-01T12:00:00`).toLocaleDateString('ru-RU', { month:'long', year:'numeric' }) : '';
let state = { clients:[], deals:[], documents:[], movements:[], tasks:[], today:'', settings:{} };
let view = 'overview';
let selectedMonth = '';
let selectedClient = null;
let searchText = '';
let dealSearchText = '';
let dealCenterFilter = 'all';
let dealStageFilter = 'all';
let editing = null;
function monthStorageKey() { return `crm-selected-month-${state.imports?.[0]?.source_sha256?.slice(0, 12) || 'local'}`; }
function rememberMonth(month) {
  selectedMonth = month;
  localStorage.setItem(monthStorageKey(), month);
  localStorage.setItem(`${monthStorageKey()}-calendar`, state.today.slice(0, 7));
}

async function api(url, method = 'GET', body) {
  const response = await fetch(url, { method, headers: body ? { 'Content-Type':'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Не удалось выполнить действие.');
  return result;
}
async function reload() {
  state = await api('/api/state');
  const calendarMonth = state.today.slice(0, 7);
  const savedIn = localStorage.getItem(`${monthStorageKey()}-calendar`);
  if (!selectedMonth || savedIn !== calendarMonth)
    rememberMonth(savedIn === calendarMonth ? localStorage.getItem(monthStorageKey()) || calendarMonth : calendarMonth);
  $('#month').value = selectedMonth;
  render();
}
function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove('show'), 4000);
}
function clientName(id) { return state.clients.find(x => x.id === Number(id))?.full_name || 'Клиент не найден'; }
const centers = [
  ['Демо-партнёр А','partner-a'], ['Демо-центр Б','center-b'], ['Демо-центр В','center-c'],
  ['Демо-центр Г','center-d'], ['Демо-центр Д','center-e'], ['Сам (без УЦ)','self'],
];
function centerLogo(name) {
  const icon = centers.find(([label]) => label === name)?.[1] || 'self';
  return `<img class="center-logo" src="/assets/${icon}.svg" alt="">`;
}
function centerBadge(name) {
  return `<span class="center-badge">${centerLogo(name)}<span>${escape(name || 'УЦ не указан')}</span></span>`;
}
function statusName(deal) {
  if (!dealPaymentDate(deal)) return 'Не оплачено';
  if (deal.doc_received) return dealFollowUpReasons(deal)[0] || 'Закрыто';
  if (deal.doc_sent) return 'В пути';
  if (deal.frdo_checked) return 'ФРДО проверено';
  if (deal.frdo_status === 'Не требуется') return 'ФРДО не требуется';
  if (deal.scan_received) return 'Нет в ФРДО';
  if (deal.portal_access) return 'Ждём скан';
  if (deal.sent_to_work) return 'В работе';
  return 'Не запущено';
}
function statusClass(label) {
  if (label === 'Закрыто' || label === 'ФРДО не требуется') return 'good';
  if (label === 'Не оплачено' || label === 'Клиент не оплатил' || label === 'Нет в ФРДО') return 'late';
  if (label === 'В пути') return 'blue';
  if (label === 'ФРДО проверено') return 'violet';
  if (['В работе','Ждём скан','УЦ не рассчитался','Не оплачено в УЦ','Агенту не выплачено'].includes(label)) return 'warn';
  return '';
}
function dealStageButtons(deal) {
  const frdo = deal.frdo_status || (deal.frdo_checked ? 'Да' : 'Нет');
  const button = (key, label, tone) =>
    `<button type="button" class="stage-flag ${tone} ${deal[key] ? 'on' : 'off'}" data-stage-toggle="${deal.id}:${key}" aria-pressed="${deal[key] ? 'true' : 'false'}" title="${deal[key] ? 'Снять отметку' : 'Отметить'}: ${label}"><span>${deal[key] ? '✓' : '○'}</span>${label}</button>`;
  return `<div class="stage-flags">
    ${button('sent_to_work', 'В работу', 'work')}
    ${button('portal_access', 'Доступ', 'portal')}
    ${button('scan_received', 'Скан', 'scan')}
    <label class="frdo-inline ${frdo === 'Да' ? 'yes' : frdo === 'Не требуется' ? 'na' : 'no'}">ФРДО <select data-frdo-status="${deal.id}" aria-label="ФРДО: ${escape(clientName(deal.client_id))}"><option value="Нет" ${frdo === 'Нет' ? 'selected' : ''}>Нет</option><option value="Да" ${frdo === 'Да' ? 'selected' : ''}>Да</option><option value="Не требуется" ${frdo === 'Не требуется' ? 'selected' : ''}>Не требуется</option></select></label>
    ${button('doc_sent', 'В пути', 'sent')}
    ${button('doc_received', 'Получен', 'received')}
  </div>`;
}
function matchesStageFilter(deal) {
  return dealStageFilter === 'all' ||
    (dealStageFilter === 'open' && dealFollowUpReasons(deal).length > 0) ||
    (dealStageFilter === 'closed' && dealFollowUpReasons(deal).length === 0) ||
    (dealStageFilter === 'no_frdo' && (deal.frdo_status === 'Нет' || (!deal.frdo_status && !deal.frdo_checked))) ||
    (dealStageFilter === 'in_frdo' && Boolean(deal.frdo_checked)) ||
    (dealStageFilter === 'frdo_not_required' && deal.frdo_status === 'Не требуется') ||
    (dealStageFilter === 'in_transit' && deal.doc_sent && !deal.doc_received) ||
    (dealStageFilter === 'not_sent' && !deal.doc_sent) ||
    (dealStageFilter === 'not_started' && !deal.sent_to_work);
}
function heading(title, description, button = '') {
  return `<div class="page-heading"><div><h2>${title}</h2><p>${description}</p></div>${button}</div>`;
}
function empty(title, detail, button = '') {
  return `<div class="empty"><strong>${title}</strong><p>${detail}</p>${button}</div>`;
}
function render() {
  const titles = { overview:'Обзор', clients:'Клиенты', deals_mine:'Сделки со мной',
    deals_center:'Сделки с УЦ', documents:'Документы', calendar:'Календарь',
    money:'Движение денег', payables:'Кому платить' };
  $('#view-title').textContent = titles[view];
  document.querySelectorAll('[data-view]').forEach(x => x.classList.toggle('active', x.dataset.view === view));
  $('#content').innerHTML = ({ overview:renderOverview, clients:renderClients,
    deals_mine:() => renderDeals('mine'), deals_center:() => renderDeals('center'),
    documents:renderDocuments, calendar:renderCalendar, money:renderMoney,
    payables:renderPayables })[view]();
  if (view === 'deals_mine' || view === 'deals_center') setupDealScrollbars();
}
function setupDealScrollbars() {
  document.querySelectorAll('.deal-table-panel').forEach(panel => {
    const top = panel.querySelector('.table-top-scroll');
    const body = panel.querySelector('.table-wrap');
    const table = body.querySelector('table');
    top.firstElementChild.style.width = `${table.scrollWidth}px`;
    top.hidden = table.scrollWidth <= body.clientWidth + 1;
    if (top.dataset.bound) return;
    top.dataset.bound = '1';
    top.addEventListener('scroll', () => { if (body.scrollLeft !== top.scrollLeft) body.scrollLeft = top.scrollLeft; });
    body.addEventListener('scroll', () => { if (top.scrollLeft !== body.scrollLeft) top.scrollLeft = body.scrollLeft; });
  });
}
window.addEventListener('resize', () => {
  if (view === 'deals_mine' || view === 'deals_center') setupDealScrollbars();
});
function renderOverview() {
  const { totals, settlements } = summarize(state.deals, state.movements, selectedMonth);
  const reminders = state.documents.map(x => documentReminder(x, state.today)).filter(x => x?.visible)
    .sort((a,b) => a.expires_on.localeCompare(b.expires_on));
  const tasks = state.tasks.filter(x => !x.done && !x.cancelled_by_deal && x.due_on <= state.today)
    .sort((a,b) => a.due_on.localeCompare(b.due_on));
  const dashboard = [
    ['Оплаченных сделок', totals.count, monthName(selectedMonth), 'accent'],
    ['Оплачено клиентами', rub(totals.clientAmount), 'Только поступления этого месяца'],
    ['Остаётся мне', rub(totals.mineNet), 'После расходов и агентских'],
    ['Ещё выплатить из своих', rub(totals.toCenter + totals.toAgents), 'УЦ и все невыплаченные агентские'],
    ['Мои деньги в УЦ', rub(settlements.reduce((sum,item) => sum + item.deposit, 0)), 'Накопительный остаток'],
    ['Ожидаемые оплаты', rub(totals.clientsUnpaid), 'По счетам этого месяца'],
    ['Не выплачено агентам', rub(totals.toAgents), 'По сделкам выбранного месяца'],
    ['Напоминаний к действию', reminders.length + tasks.length, 'Документы и задачи'],
  ].map(([label,value,caption,accent]) => `<div class="metric ${accent || ''}"><label>${label}</label><strong>${escape(value)}</strong><small>${escape(caption)}</small></div>`).join('');
  const taskRows = tasks.map(task => `<div class="task"><div class="task-info"><strong>${escape(task.title)}</strong><small>${task.client_id ? escape(clientName(task.client_id)) + ' · ' : ''}${escape(task.notes || 'Задача')}</small></div><span class="task-date">${prettyDate(task.due_on)}</span><button class="button small quiet" data-task-done="${task.id}">Выполнено</button></div>`).join('')
    + reminders.map(doc => `<div class="task"><div class="task-info">${reminderLines(doc)}</div><span class="task-date">${doc.overdue ? '<span class="status late">Просрочен</span>' : prettyDate(doc.remind_on)}</span><button class="button small quiet" data-done="${doc.id}">Выполнено</button></div>`).join('')
    || empty('Пока нет напоминаний', 'Задачи появятся в назначенный день, документы — за 6 месяцев до окончания.', '<button class="button small quiet" data-new="tasks">Добавить задачу</button>');
  const settleRows = settlements.length ? settlements.filter(item => item.center !== 'Без УЦ').map(item => `<tr><td>${centerBadge(item.center)}</td><td class="right">${rub(item.due)}</td><td class="right">${rub(item.deposit)}</td><td class="right"><strong>${rub(item.payFromCard)}</strong></td><td class="right">${rub(item.clientsUnpaid)}</td></tr>`).join('')
    : `<tr><td colspan="5">${empty('Движений пока нет', 'Добавьте сделку или движение денег, чтобы увидеть расчёт.')}</td></tr>`;
  const importNotice = state.imports?.length
    ? `Загружен файл «${escape(state.imports[0].source_book)}»: ${state.imports[0].deal_count} сделок и ${state.imports[0].movement_count} движений. Данные доступны по месяцам через выбор вверху.`
    : 'Демонстрационные данные. Клиенты, суммы и даты вымышлены.';
  return `${heading('Картина за месяц', `Показан ${monthName(selectedMonth)}. Остатки по УЦ учитывают сделки и движения за все месяцы.`, '<button class="button primary" data-view="payables">Открыть «Кому платить»</button>')}
    <div class="hint">${importNotice}</div>
    <div class="metric-grid">${dashboard}</div>
    <div class="two-col"><section class="panel"><div class="panel-head"><h3>Кому платить и кто должен мне</h3><small>${monthName(selectedMonth)}</small></div><div class="table-wrap"><table><thead><tr><th>Учебный центр</th><th class="right">В УЦ</th><th class="right">Мои деньги в УЦ</th><th class="right">С карты</th><th class="right">Клиенты не оплатили</th></tr></thead><tbody>${settleRows}</tbody></table></div></section>
    <section class="panel"><div class="panel-head"><h3>Задачи и напоминания</h3><small>${reminders.length + tasks.length} к действию</small></div><div class="panel-body">${taskRows}</div></section></div>`;
}
function avatar(client, large = false) {
  const size = large ? ' large' : '';
  return client.has_photo ? `<img class="avatar${size}" src="/api/clients/${client.id}/photo" alt="Фото клиента">`
    : `<div class="avatar${size}" aria-label="Фото не добавлено"></div>`;
}
function customer(id) { return state.clients.find(c=>c.id===Number(id)); }
function contactsOf(c) { return c?.kind==='org' ? JSON.parse(c.contacts || '[]') : []; }
function learnersOf(d) { return JSON.parse(d?.learners || '[]'); }
function contactText(c) { return [c.name,c.role,...channels(c,'phone').map(r=>r.value),...channels(c,'email').map(r=>r.value)].filter(Boolean).join(' · '); }
function matchesContact(c,q) {
  const digits=q.replace(/\D/g,'');
  return contactText(c).toLowerCase().includes(q.toLowerCase()) ||
    (digits.length>=3 && channels(c,'phone').some(r=>r.value.replace(/\D/g,'').includes(digits)));
}
function contactMatch(c,q) { return q.trim() && contactsOf(c).find(p=>matchesContact(p,q.trim())); }
function contactRow(c={}, primary=false) {
  return `<fieldset class="contact-row" data-contact-id="${escape(c.id||'')}"><legend>Контакт по обучению</legend>
    ${[['name','Имя'],['role','Роль или должность'],['notes','Комментарий']].map(([k,l])=>`<label>${l}<input data-contact-field="${k}" value="${escape(c[k]||'')}"></label>`).join('')}
    ${channelFields(c,'phone')}${channelFields(c,'email')}<label><input type="radio" name="primary_contact" ${primary?'checked':''}> Основной</label>
    <button type="button" class="button small secondary" data-remove-contact>Убрать контакт</button></fieldset>`;
}
function contactList(c) {
  return contactsOf(c).map(p=>`<p><strong>${escape(p.name)}</strong>${p.primary?' · Основной':''}<br>${escape([p.role,p.phone,p.email,p.notes].filter(Boolean).join(' · '))}</p>`).join('') || '<p>Контакты пока не указаны</p>';
}
function recipient(doc) {
  return doc.recipient || (customer(doc.client_id)?.kind==='person' ? clientName(doc.client_id) : 'Слушатель не указан');
}
function relatedDocs(docs) {
  return docs.length ? `<div class="table-wrap"><table><thead><tr><th>Слушатель</th><th>Документ</th><th>Действует до</th><th>Сделка</th></tr></thead><tbody>${docs.map(d=>`<tr><td>${escape(recipient(d))}</td><td>${escape(d.title)}</td><td>${prettyDate(d.expires_on)}</td><td>${d.deal_id?'№ '+d.deal_id:'—'}</td></tr>`).join('')}</tbody></table></div>` : '<p>Документов пока нет</p>';
}
function reminderLines(doc) {
  const c=customer(doc.client_id), deal=state.deals.find(d=>d.id===doc.deal_id);
  const explicit=deal?.training_contact;
  const p=c?.kind==='person'?c:contactsOf(c).find(p=>explicit?p.id===explicit:p.primary);
  const via=p && (p.phone || p.email);
  const source=c?.kind==='person'?'карточка физлица':explicit?'контакт сделки':'основной контакт организации';
  const target=via ? [p.name || p.full_name,p.name?c.full_name:'',via].filter(Boolean).join(' · ')+' ('+source+')' : 'Уточнить, кому напомнить';
  const edit=deal && c?.kind==='org' && contactsOf(c).length?'deals:'+deal.id:'clients:'+doc.client_id;
  return `<strong>У кого заканчивается документ — ${escape(recipient(doc))} · ${escape(doc.title)} · ${prettyDate(doc.expires_on)}</strong><small>Кому напомнить — ${escape(target)}</small>${via?'':`<button class="button small secondary" data-edit="${edit}">Выбрать контакт</button>`}`;
}
function refreshPeopleFields(item={}) {
  const form=$('#editor-form'), c=customer(form.elements.client_id?.value);
  if(editing.kind==='deals'){
    const org=c?c.kind==='org':form.elements.new_kind?.value==='org';
    const contactsPanel=$('#order-contacts');
    contactsPanel.hidden=!c;
    if(c){
      const channelsHtml=viewChannels(c.kind==='org'?{...c,...profile(c)}:c);
      contactsPanel.innerHTML='<h3>Контакты заказчика</h3>'+ (channelsHtml || '<span>Телефон и почта не указаны</span>')+
        (c.mailing_address?'<div>Адрес для отправки документов · '+escape(c.mailing_address)+'</div>':'');
    } else contactsPanel.replaceChildren();
    const block=$('#deal-people');
    block.hidden=!org;
    form.elements.new_kind.closest('.field').hidden=Boolean(c);
    if($('#create-org'))$('#create-org').hidden=Boolean(c);
    drawGroup();
    const chosen=item.training_contact || '', contacts=contactsOf(c);
    const primary=contacts.find(p=>p.primary);
    $('#deal-contact').innerHTML=select('Контакт по обучению','training_contact',chosen,[
      ['',primary?'Основной · '+contactText(primary):'Основной контакт не указан'],
      ...(chosen && !contacts.some(p=>p.id===chosen)?[[chosen,'Выбранный контакт недоступен']]:[]),
      ...contacts.map(p=>[p.id,contactText(p)])]);
  }
  if(editing.kind==='documents'){
    const deals=state.deals.filter(d=>d.client_id===c?.id);
    $('#document-deal').innerHTML=select('Сделка','deal_id',item.deal_id||'',[['','Без привязки'],...deals.map(d=>[d.id,'№ '+d.id+' · '+prettyDate(d.paid_date)+' · '+d.center])]);
    const deal=deals.find(d=>d.id===Number(item.deal_id));
    const group=roster(deal),people=group.map(p=>p.name);
    const picked=item.recipient_id || (!item.id && group.length===1?group[0].id:'');
    const options=group.map(p=>[p.id,personLabel(p,group)]);
    if(item.recipient_id && !options.some(([k])=>k===item.recipient_id))options.push([item.recipient_id,item.recipient]);
    $('#document-person').innerHTML=options.length?select('Слушатель','document_person',picked,[['','Ввести ФИО вручную'],...options]):'';
    form.elements.recipient.readOnly=Boolean(picked);
    const value=item.recipient || (c?.kind==='person'?c.full_name:(!item.id && people.length===1?people[0]:''));
    form.elements.recipient.value=value;
    form.elements.recipient.required=!item.id && Boolean(c);
    $('#recipient-list').innerHTML='';
  }
}


const legalFields=[['legal_name','Полное юридическое наименование'],['inn','ИНН'],['kpp','КПП'],['legal_address','Юридический адрес']];
function profile(c={}) { return JSON.parse(c.org_profile || '{}'); }
function channels(owner,key) {
  return owner[key+'s'] ?? (owner[key]?[{value:owner[key],label:''}]:[]);
}
function channelLine(key,row={}) {
  const label=key==='phone'?'Телефон':'Email';
  return `<div class="channel-line"><label>${label}<input data-channel-value type="${key==='phone'?'tel':'email'}" value="${escape(row.value)}"></label><label>Подпись<input data-channel-label value="${escape(row.label)}"></label><button type="button" class="button small quiet" data-drop-channel aria-label="Удалить строку">×</button></div>`;
}
function channelFields(owner,key){
  const list=channels(owner,key);
  return `<div class="channels" data-channels="${key}"><div>${(list.length?list:[{}]).map(r=>channelLine(key,r)).join('')}</div><button class="button small quiet" type="button" data-add-channel>+ ${key==='phone'?'Телефон':'Email'}</button></div>`;
}
function readChannels(container,key){
  return [...container.querySelectorAll('[data-channels="'+key+'"] .channel-line')].map(el=>({
    value:el.querySelector('[data-channel-value]').value.trim(),label:el.querySelector('[data-channel-label]').value.trim()
  })).filter(r=>r.value);
}
function viewChannels(owner){
  return ['phone','email'].flatMap(k=>channels(owner,k)).map(r=>`<div class="org-channel"><span>${escape(r.label)}</span> ${escape(r.value)} <button type="button" class="button small quiet" data-copy="${escape(r.value)}" title="Скопировать">Копировать</button></div>`).join('');
}
function orgFields(c){
  const info=profile(c);
  return `<div class="wide" id="org-fields"><div id="common-channels">${channelFields({...c,...info},'phone')}${channelFields({...c,...info},'email')}</div><details><summary>Реквизиты</summary><div class="form-grid">${legalFields.map(([key,label])=>input(label,key,info[key])).join('')}</div></details><div id="org-matches"></div></div>`;
}
function duplicateChoices(){
  const form=$('#editor-form');
  if(editing?.kind!=='clients' || form.elements.kind.value!=='org') return [];
  const name=form.elements.full_name.value.trim().toLowerCase(),inn=form.elements.inn.value.trim();
  return state.clients.filter(c=>c.id!==Number(editing.id) && ((name && c.full_name.trim().toLowerCase()===name) || (inn && profile(c).inn===inn)));
}
function showDuplicates(){
  const matches=duplicateChoices();
  $('#org-matches').innerHTML=matches.length?`<div class="hint">Найдена карточка с таким названием или ИНН. ${matches.map(c=>`<details><summary>Открыть · ${escape(c.full_name)} №${c.id}</summary>${escape([profile(c).inn,c.phone,c.email,c.mailing_address].filter(Boolean).join(' · '))} ${draftDeal?`<button type="button" class="button small secondary" data-use-org="${c.id}">Выбрать для сделки</button>`:`<button type="button" class="button small secondary" data-existing-org="${c.id}">Перейти в карточку</button>`}</details>`).join('')}<label><input type="checkbox" id="separate-org"> Сохранить как отдельную запись</label></div>`:'';
}
function roster(d) { return (state.enrollment||[]).filter(e=>e.deal_id===d?.id).map(e=>state.participants.find(p=>p.id===e.person_id)).filter(Boolean); }
function dealLink(d){return d?`<button class="button small quiet" data-edit="deals:${d.id}">№${d.id} · ${prettyDate(d.paid_date)}</button>`:'—';}
function clientOrders(client) {
  const deals=state.deals.filter(d=>d.client_id===client.id)
    .sort((a,b)=>b.paid_date.localeCompare(a.paid_date) || b.id-a.id);
  const rows=deals.map(d=>`<tr><td>${dealLink(d)}</td><td>${escape(d.direction || 'Не указана')}</td><td>${escape(d.center || '—')}</td><td>${d.doc_issued_date?prettyDate(d.doc_issued_date):'Не указана'}</td></tr>`).join('');
  return `<details class="panel-body client-orders" open><summary><strong>Сделки · ${deals.length}</strong></summary>${rows?`<div class="table-wrap"><table><thead><tr><th>Сделка и дата</th><th>Программа / направление</th><th>Учебный центр</th><th>Дата выдачи документа</th></tr></thead><tbody>${rows}</tbody></table></div>`:'<p>Пока нет сделок.</p>'}</details>`;
}
function orgCard(c){
 const info=profile(c), deals=state.deals.filter(d=>d.client_id===c.id), docs=state.documents.filter(d=>d.client_id===c.id);
 const records=docs.map(doc=>[recipient(doc),deals.find(d=>d.id===doc.deal_id),doc]);
 for(const d of deals) for(const p of roster(d)) if(!docs.some(doc=>doc.deal_id===d.id && doc.recipient_id===p.id)) records.push([p.name,d,null]);
 const table=(headers,rows)=>`<div class="table-wrap"><table><thead><tr>${headers.map(h=>'<th>'+h+'</th>').join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
 const legal=legalFields.filter(([k])=>info[k]);
 return `<section class="panel org-card"><header class="detail-header panel-body">${avatar(c,true)}<h2>${escape(c.full_name)}</h2><div class="detail-actions"><button class="button primary" data-org-deal="${c.id}">Создать сделку</button><button class="button secondary" data-edit="clients:${c.id}">Изменить</button><label class="button quiet">Загрузить фото<input type="file" id="photo-input" data-photo="${c.id}" accept="image/jpeg,image/png" hidden></label></div></header><details open><summary>Контакты</summary>${viewChannels({...c,...info})}${c.mailing_address?'<h4>Адрес для отправки документов</h4>'+escape(c.mailing_address):''}${c.cloud_url?'<p>'+folderControl(c)+'</p>':''}${c.notes?'<p>'+escape(c.notes)+'</p>':''}<h4>Контактные лица</h4>${contactsOf(c).map(p=>`<article><strong>${escape(p.name)}</strong> ${escape(p.role)} ${p.primary?' · Основной по обучению':''}${viewChannels(p)}${p.notes?'<small>'+escape(p.notes)+'</small>':''}</article>`).join('')}<button class="button small secondary" data-org-add="${c.id}">+ Контакт</button>${legal.length?`<details><summary>Реквизиты</summary>${legal.map(([k,l])=>'<p>'+l+' · '+escape(info[k])+'</p>').join('')}</details>`:''}</details>${clientOrders(c)}<details><summary>Слушатели и документы</summary>${table(['ФИО','Сделка','Документ','Действует до'],records.map(([name,d,doc])=>`<tr><td>${escape(name)}</td><td>${dealLink(d)}</td><td>${doc?`<button class="button small quiet" data-edit="documents:${doc.id}">${escape(doc.title)}</button>`:'—'}</td><td>${doc?prettyDate(doc.expires_on):'—'}</td></tr>`))}</details></section>`;
}
function learnerEditor(){
 return `<div id="group-editor"><h3>Кто обучается</h3><div id="group-list"></div><div id="previous-person"></div><label>ФИО нового слушателя<input id="person-name"></label><button type="button" class="button small secondary" data-add-person>Добавить слушателя</button><details><summary>Вставить список</summary><label>По одному ФИО в строке<textarea id="paste-names"></textarea></label><button type="button" class="button small secondary" data-preview-names>Предпросмотр</button><ol id="names-preview"></ol><button type="button" hidden class="button small secondary" data-accept-names>Добавить в группу</button></details><p id="group-message" role="status"></p></div>`;
}
function drawGroup(){
 const list=editing.roster||[], c=customer($('#editor-form').elements.client_id.value);
 $('#group-list').innerHTML=list.map(p=>{
 const doc=state.documents.find(d=>d.recipient_id===p.id && d.deal_id===Number(editing.id));
 return `<div class="org-person"><span>${escape(personLabel(p,list))}</span> <button type="button" class="button small quiet" data-remove-person="${p.id}">Убрать</button>${doc?'<small>Документ · '+escape(doc.title)+'</small>':''}</div>`;}).join('');
 const choices=(state.participants||[]).filter(p=>p.client_id===c?.id && !list.some(l=>l.id===p.id));
 $('#previous-person').innerHTML=choices.length?select('Ранее указанные слушатели','previous_person','',[['','Выберите слушателя'],...choices.map(p=>[p.id,personLabel(p,choices)])]):'';
}
function personLabel(p,list){
 if(list.filter(other=>other.name===p.name).length<2)return p.name;
 const links=state.enrollment.filter(e=>e.person_id===p.id).map(e=>'№'+e.deal_id);
 return p.name+' · '+(links.join(', ')||'без сделки')+' · '+p.id.slice(-6);
}
function newPeople(names){editing.roster.push(...names.map(name=>({name,id:crypto.randomUUID()})));drawGroup();$('#editor').dataset.dirty='1';}
let draftDeal=null;
function startOrg(){
 const fields=$('#dialog-fields'), nodes=document.createDocumentFragment();
 while(fields.firstChild)nodes.append(fields.firstChild);
 draftDeal={nodes,editing,title:$('#dialog-title').textContent,dirty:$('#editor').dataset.dirty};
 const typed=draftDeal.nodes.querySelector('#f-client-query').value;
 openEditor('clients',null,{full_name:typed,kind:'org'});
}
function returnDeal(id){
 const saved=draftDeal;if(!saved)return;
 draftDeal=null;editing=saved.editing;$('#dialog-fields').replaceChildren(saved.nodes);
 $('#dialog-title').textContent=saved.title;$('#editor').dataset.dirty=saved.dirty;
 if(id){const c=customer(id);$('#f-client-query').value=c.full_name;$('#editor-form').elements.client_id.value=c.id;editing.roster=[];refreshPeopleFields();$('#client-suggestions').hidden=true;}
 if(!$('#editor').open)$('#editor').showModal();
}


const kinds = [['person','Физлицо'], ['org','Организация']];
function updateKind() {
  const kind=$('#editor-form').elements.kind.value;
  $('#customer-contacts').hidden=kind!=='org';
  $('#org-fields').hidden=kind!=='org';
  for(const key of ['phone','email']){
    const el=$('#editor-form').elements[key];el.closest('.field').hidden=kind==='org';el.disabled=kind==='org';
  }
  for(const el of document.querySelectorAll('#org-fields input,#customer-contacts input'))el.disabled=kind!=='org';
  if(kind==='org')showDuplicates();
  $('label[for="f-full_name"]').textContent=kind==='org'?'Название организации *':kind==='person'?'ФИО *':'Имя / название клиента *';
}
function folderControl(client) {
  if (!client.cloud_url) return 'Папка не указана';
  if (/^[a-z]:\\/i.test(client.cloud_url)) {
    return '<button class="button small secondary" data-folder="'+client.id+'">Открыть в Проводнике</button><small class="muted">'+escape(client.cloud_url)+'</small>';
  }
  return '<a href="'+escape(client.cloud_url)+'" target="_blank" rel="noopener noreferrer">Открыть папку в Облаке Mail</a>';
}
function customerMatches(c,term) {
  const q=term.trim().toLowerCase(),info=profile(c);
  const owner={...c,...info};
  return !q || [c.full_name,info.inn,...channels(owner,'phone').map(r=>r.value),...channels(owner,'email').map(r=>r.value)].some(v=>v && v.toLowerCase().includes(q)) || contactMatch(c,q);
}
function renderClients() {
  const filtered = state.clients.filter(x => customerMatches(x,searchText));
  const cards = filtered.length ? `<div class="client-grid">${filtered.map(client => `<div class="client-card">${avatar(client)}<div><h3>${escape(client.full_name)}</h3><p>${contactMatch(client,searchText) ? "Контакт: "+escape(contactText(contactMatch(client,searchText))) : escape(client.email || client.phone || 'Контакты не указаны')}</p><button class="button small quiet" data-client="${client.id}">Открыть карточку</button></div></div>`).join('')}</div>`
    : `<div class="panel">${empty(state.clients.length ? 'Ничего не найдено' : 'Клиентов пока нет', state.clients.length ? 'Попробуйте другой запрос.' : 'Добавьте первого клиента, чтобы вести сделки и документы.', '<button class="button primary" data-new="clients">Добавить клиента</button>')}</div>`;
  const client = state.clients.find(x => x.id === selectedClient);
  const detail = client?.kind==='org' ? orgCard(client) : client ? `<section class="panel"><div class="panel-body"><div class="detail-header">${avatar(client, true)}<div><h2>${escape(client.full_name)}</h2><p>${escape(client.email || client.phone || 'Контакты не указаны')}</p></div><div class="detail-actions"><button class="button primary" data-org-deal="${client.id}">Создать сделку</button><button class="button secondary" data-edit="clients:${client.id}">Изменить</button><label class="button quiet">Загрузить фото<input type="file" id="photo-input" data-photo="${client.id}" accept="image/jpeg,image/png" hidden></label></div></div></div><div class="panel-body"><dl class="detail-grid"><div><dt>Телефон</dt><dd>${escape(client.phone || '—')}</dd></div><div><dt>Электронная почта</dt><dd>${escape(client.email || '—')}</dd></div><div><dt>Адрес для документов</dt><dd>${escape(client.mailing_address || '—')}</dd></div><div><dt>Папка в Облаке Mail</dt><dd>${folderControl(client)}</dd></div><div class="field wide"><dt>Мои комментарии</dt><dd class="note-box">${escape(client.notes || '—')}</dd></div></dl></div>${clientOrders(client)}</section>` : '';
  return `${heading('Клиенты', 'Контакты, адреса и папки документов.', '<button class="button primary" data-new="clients">Добавить клиента</button>')}<div class="toolbar"><input id="client-search" class="search" placeholder="Поиск по имени, почте или телефону" value="${escape(searchText)}" aria-label="Поиск клиентов"><span class="muted">Всего клиентов: ${state.clients.length}</span></div>${detail}${cards}`;
}
function renderDeals(flow) {
  const query = dealSearchText.trim().toLocaleLowerCase('ru-RU');
  const { current:monthDeals, listed, carried:carriedDeals, global } =
    dealListBuckets(state.deals, flow, selectedMonth, dealStageFilter, Boolean(query));
  const visibleDeals = [...listed, ...carriedDeals];
  const matches = deal =>
    (!query || `${clientName(deal.client_id)} ${deal.center} ${deal.direction} ${deal.counterparty}`.toLocaleLowerCase('ru-RU').includes(query)) &&
    (dealCenterFilter === 'all' || (dealCenterFilter === '__blank__' ? !deal.center : deal.center === dealCenterFilter)) &&
    matchesStageFilter(deal);
  const currentRows = listed.filter(matches)
    .sort((a,b) => Number(dealFollowUpReasons(a).length === 0) - Number(dealFollowUpReasons(b).length === 0) ||
      b.paid_date.localeCompare(a.paid_date) || b.id - a.id);
  const carriedRows = carriedDeals.filter(matches)
    .sort((a,b) => a.paid_date.localeCompare(b.paid_date) || a.id - b.id);
  const moneyFlow = flow === 'mine';
  const title = moneyFlow ? 'Сделки со мной' : 'Сделки с УЦ';
  const description = moneyFlow
    ? 'Клиент платит вам. Здесь отмечаются перевод в учебный центр и выплата агенту.'
    : 'Клиент платит учебному центру. Здесь видно вашу долю, способ выплаты и расчёт с УЦ.';
  const columns = moneyFlow
    ? '<th class="right">От клиента</th><th class="right">В УЦ</th><th class="right">Моя доля</th><th class="right">Агентские</th><th class="right">Мне</th><th class="right">С карты</th>'
    : '<th class="right">От клиента</th><th class="right">Моя доля</th><th>Получение денег</th><th class="right">Агентские</th><th class="right">Мне</th><th class="right">С карты</th>';
  const makeRows = (items, carried = false) => items.map(deal => {
    const f = dealFigures(deal);
    const stage = statusName(deal);
    const reasons = carried ? dealFollowUpReasons(deal) : [];
    const notePreview = String(deal.notes || '').replace(/\s+/g, ' ').trim().slice(0, 75);
    const comment = `<details class="deal-comment"><summary>${notePreview ? `💬 ${escape(notePreview)}${String(deal.notes).length > 75 ? '…' : ''}` : '💬 Добавить комментарий'}</summary><textarea data-comment-text="${deal.id}" aria-label="Комментарий к сделке">${escape(deal.notes || '')}</textarea><button type="button" class="button small secondary" data-save-comment="${deal.id}">Сохранить комментарий</button></details>`;
    const middle = moneyFlow
      ? `<td class="right">${rub(f.amount)}</td><td class="right">${rub(deal.to_center)}</td><td class="right">${rub(f.share)}</td><td class="right">${rub(deal.agent_fee)}</td><td class="right"><strong>${rub(f.net)}</strong></td><td class="right">${rub(f.centerDue + f.agentDue)}</td>`
      : `<td class="right">${rub(f.amount)}</td><td class="right">${rub(f.share)}</td><td>${escape(deal.payout_method || '—')}</td><td class="right">${rub(deal.agent_fee)}</td><td class="right"><strong>${rub(f.net)}</strong></td><td class="right">0 ₽</td>`;
    return `<tr class="${carried ? 'deal-carried' : dealFollowUpReasons(deal).length === 0 ? 'deal-closed' : ''}"><td class="nowrap"><span>Сделка: ${prettyDate(deal.paid_date)}</span><span class="carry-origin">${dealPaymentDate(deal) ? `Оплата: ${prettyDate(dealPaymentDate(deal))}` : 'Оплата ожидается'}</span></td><td><strong>${escape(clientName(deal.client_id))}</strong><span class="muted">${escape(deal.direction || deal.counterparty || '')}</span><button type="button" class="deal-open" data-edit="deals:${deal.id}">Открыть сделку</button>${comment}</td><td>${centerBadge(deal.center)}</td><td class="stage-cell"><span class="status ${statusClass(stage)}">${escape(stage)}</span>${carried ? `<div class="carry-reasons">${reasons.map(reason => `<span>${escape(reason)}</span>`).join('')}</div>` : ''}${dealStageButtons(deal)}</td>${middle}</tr>`;
  }).join('');
  const paidThisMonth = state.deals.filter(x => !x.cancelled_at && x.flow === flow && monthOf(dealPaymentDate(x)) === selectedMonth);
  const amount = paidThisMonth.reduce((sum,deal) => sum + dealFigures(deal).amount, 0);
  const net = paidThisMonth.reduce((sum,deal) => sum + dealFigures(deal).net, 0);
  const centerOptions = [...new Set(visibleDeals.map(x=>x.center))].sort((a,b)=>a.localeCompare(b,'ru'))
    .map(center => `<option value="${escape(center || '__blank__')}" ${dealCenterFilter === (center || '__blank__') ? 'selected' : ''}>${escape(center || 'УЦ не указан')}</option>`).join('');
  const stageOptions = [['all','Все этапы'],['open','Не закрыты'],['no_frdo','Нет в ФРДО'],
    ['in_frdo','ФРДО проверено'],['frdo_not_required','ФРДО не требуется'],['in_transit','В пути'],['not_sent','Ещё не отправлены'],
    ['not_started','Не запущены'],['closed','Закрыты']];
  const tableHead = `<thead><tr><th>Сделка / оплата</th><th>Клиент / направление</th><th>Учебный центр</th><th>Этапы · нажмите для отметки</th>${columns}</tr></thead>`;
  const table = (rows, fallback) => `<div class="panel deal-table-panel"><div class="table-top-scroll" aria-label="Прокрутка таблицы по горизонтали"><div></div></div><div class="table-wrap"><table class="deals-table">${tableHead}<tbody>${rows || `<tr><td colspan="10">${fallback}</td></tr>`}</tbody></table></div></div>`;
  const quickFilters = [['all','Месяц + незавершённые'],['open','Незакрытые'],
    ['closed','Закрытые'],['no_frdo','Нет в ФРДО']];
  const quickFilterButtons = quickFilters.map(([key,label]) =>
    `<button type="button" class="deal-filter-chip ${dealStageFilter === key ? 'active' : ''}" data-deal-filter="${key}" aria-pressed="${dealStageFilter === key ? 'true' : 'false'}">${label}</button>`).join('');
  const listTitle = global ? `Сделки за все месяцы · ${query ? 'поиск' : stageOptions.find(([key]) => key === dealStageFilter)?.[1] || 'фильтр'}`
      : `Сделки и оплаты за ${monthName(selectedMonth)}`;
  return `${heading(title, description, '<button class="button primary" data-new="deals">Добавить сделку</button>')}
    ${global ? `<div class="hint">Показаны сделки за всю историю. Фильтр и поиск не меняют месячные денежные итоги.</div>` : `<div class="flow-summary"><div><span>Оплаченных сделок за ${monthName(selectedMonth)}</span><strong>${paidThisMonth.length}</strong></div><div><span>Оплачено клиентами</span><strong>${rub(amount)}</strong></div><div><span>Остаётся мне</span><strong>${rub(net)}</strong></div></div>`}
    <div class="deal-quick-filters" aria-label="Быстрые фильтры сделок">${quickFilterButtons}</div>
    <div class="deal-filters"><label class="filter-search">Поиск по фамилии или УЦ<input id="deal-search" type="search" placeholder="Фамилия, центр или направление" value="${escape(dealSearchText)}"></label><label>Учебный центр<select id="deal-center-filter"><option value="all">Все центры</option>${centerOptions}</select></label><label>Этап<select id="deal-stage-filter">${stageOptions.map(([value,label])=>`<option value="${value}" ${dealStageFilter === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label><span class="filter-count">${global ? `Найдено ${currentRows.length} за все месяцы` : `Показано ${currentRows.length} за месяц и ${carriedRows.length} незавершённых из прошлых месяцев`}</span></div>
    ${!global && carriedDeals.length ? `<div class="carry-heading"><div><h3>Незавершённые из прошлых месяцев <span>${carriedRows.length}</span></h3><p>Сделки показаны для работы со статусами. Их суммы остаются в месяце оплаты и не прибавляются к итогам ${monthName(selectedMonth)}.</p></div></div>${table(makeRows(carriedRows, true), empty('По фильтрам ничего не найдено', 'Измените поиск или фильтр.'))}` : ''}
    <div class="carry-heading current"><div><h3>${escape(listTitle)} <span>${currentRows.length}</span></h3><p>${global ? 'Можно искать по фамилии, учебному центру и направлению среди всех месяцев.' : 'В денежные итоги входят только сделки с фактической датой оплаты в этом месяце.'}</p></div></div>
    ${table(makeRows(currentRows), empty(listed.length ? 'По фильтрам ничего не найдено' : 'Сделок не найдено', listed.length ? 'Измените поиск или фильтр.' : 'Выберите другой месяц или добавьте сделку.', listed.length || global ? '' : '<button class="button primary" data-new="deals">Добавить сделку</button>'))}`;
}

function renderPayables() {
  const { totals, settlements } = summarize(state.deals, state.movements, selectedMonth);
  const deals = state.deals.filter(x => !x.cancelled_at && monthOf(dealPaymentDate(x)) === selectedMonth);
  const depositTotal = settlements.reduce((sum, item) => sum + item.deposit, 0);
  const agents = new Map();
  let shareTotal = 0, ucCost = 0, otherCosts = 0, agentTotal = 0, agentPaid = 0;
  let agentsFromCard = 0, centerAgentsDue = 0;
  for (const deal of deals) {
    const figures = dealFigures(deal);
    shareTotal += figures.share;
    ucCost += figures.amount - figures.share;
    otherCosts += figures.share - figures.net - Number(deal.agent_fee || 0);
    if (Number(deal.agent_fee) > 0) {
      const name = deal.agent || 'Агент не указан';
      const item = agents.get(name) || { total:0, paid:0, due:0, centerDue:0 };
      item.total += Number(deal.agent_fee);
      agentTotal += Number(deal.agent_fee);
      if (deal.agent_paid) { item.paid += Number(deal.agent_fee); agentPaid += Number(deal.agent_fee); }
      else {
        item.due += Number(deal.agent_fee);
        if (deal.flow === 'mine') agentsFromCard += Number(deal.agent_fee);
        else { item.centerDue += Number(deal.agent_fee); centerAgentsDue += Number(deal.agent_fee); }
      }
      agents.set(name, item);
    }
  }
  const centerRows = settlements.filter(x => x.center !== 'Без УЦ').map(item =>
    `<tr><td>${centerBadge(item.center)}</td><td class="right ${item.due ? 'attention' : ''}">${rub(item.due)}</td><td class="right"><strong>${rub(item.owes)}</strong></td><td class="right">${rub(item.deposit)}</td><td class="right">${rub(item.clientsUnpaid)}</td></tr>`).join('');
  const agentRows = [...agents].sort((a,b) => a[0].localeCompare(b[0],'ru')).map(([name,amount]) =>
    `<tr><td>${escape(name)}</td><td class="right">${rub(amount.total)}</td><td class="right good-text">${rub(amount.paid)}</td><td class="right attention"><strong>${rub(amount.due)}</strong></td><td class="right">${rub(amount.centerDue)}</td></tr>`).join('');
  const agentCenterRows = deals.filter(x => x.flow === 'center' && Number(x.agent_fee) > 0)
    .sort((a,b)=>b.paid_date.localeCompare(a.paid_date)).map(deal => {
      const f = dealFigures(deal);
      return `<tr><td>${prettyDate(deal.paid_date)}</td><td>${escape(clientName(deal.client_id))}</td><td>${centerBadge(deal.center)}</td><td class="right">${rub(f.amount)}</td><td class="right">${rub(f.amount - f.share)}</td><td class="right">${rub(f.share)}</td><td class="right">${rub(deal.agent_fee)}</td><td><button class="status agent-toggle ${deal.agent_paid ? 'good' : 'warn'}" data-agent-paid="${deal.id}" aria-pressed="${deal.agent_paid ? 'true' : 'false'}" title="Нажмите, чтобы изменить оплату агенту">${deal.agent_paid ? 'Выплачено ✓' : 'Отметить выплату'}</button></td><td class="right"><strong>${rub(f.net)}</strong></td></tr>`;
    }).join('');
  const cardKnown = state.settings.card_month === selectedMonth && state.settings.card_balance !== '' && state.settings.card_balance != null;
  const cardBalance = cardKnown ? Number(state.settings.card_balance) : 0;
  const unstartedKnown = state.settings.card_month === selectedMonth && state.settings.unstarted_clients_money !== '' && state.settings.unstarted_clients_money != null;
  const unstarted = unstartedKnown ? Number(state.settings.unstarted_clients_money) : 0;
  const excelLeftOnCard = cardBalance - totals.payFromCard - unstarted;
  const plannedPayments = totals.toCenter + totals.toAgents;
  const plannedLeftOnCard = cardBalance - plannedPayments - unstarted;
  const cardSection = `<div class="balance-toolbar"><h3>Деньги на карте</h3><button class="button small secondary" data-edit-balances>Обновить остаток</button></div>
    ${cardKnown ? `<div class="balance-board"><div><span>Сейчас на карте</span><strong>${rub(cardBalance)}</strong></div><div><span>По Excel останется после списания</span><strong>${rub(excelLeftOnCard)}</strong></div><div class="highlight"><span>Если выплатить все долги с карты</span><strong>${rub(plannedLeftOnCard)}</strong></div><div><span>Всего моих по формуле Excel</span><strong>${rub(excelLeftOnCard + depositTotal)}</strong></div></div><p class="balance-note">Сценарий «выплатить все» включает агентские по сделкам с УЦ. Итог «всего моих по Excel» следует формуле книги и не является прогнозом после этих дополнительных выплат. Деньги клиентов без оформленных сделок: ${unstartedKnown ? rub(unstarted) : 'не указаны; в расчёте 0 ₽'}.</p>`
      : '<div class="hint">Остаток на карте для этого месяца не указан. Введите его вручную, как в Excel.</div>'}`;
  return `${heading('Кому платить', `Расчёты за ${monthName(selectedMonth)}. Доходы и расходы по сделкам месяца; остатки в УЦ накопительные.`, '<button class="button primary" data-edit-balances>Изменить остаток на карте</button>')}
    <div class="pay-summary"><div class="pay-hero pay-illustration"><span>Ещё нужно выплатить из ваших денег</span><strong>${rub(plannedPayments)}</strong><small>УЦ ${rub(totals.toCenter)} · агентам ${rub(totals.toAgents)}</small><img src="/assets/coins.svg" alt="" aria-hidden="true"></div><div class="pay-stat"><span>По колонке Excel «списать с карты»</span><strong>${rub(totals.payFromCard)}</strong><small>Агентам по сделкам с вами ${rub(agentsFromCard)}; ещё ${rub(centerAgentsDue)} по сделкам с УЦ</small></div><div class="pay-stat"><span>Мои деньги в учебных центрах</span><strong>${rub(depositTotal)}</strong><small>Накопительный чистый остаток по книге</small></div></div>
    <div class="money-flow"><div><span>Фактически оплачено клиентами в этом месяце</span><strong>${rub(totals.clientAmount)}</strong></div><b>−</b><div><span>Закуп / доля УЦ</span><strong>${rub(ucCost)}</strong></div><b>=</b><div class="flow-accent"><span>Моя начисленная доля</span><strong>${rub(shareTotal)}</strong></div><b>−</b><div><span>Агентские: выплачено ${rub(agentPaid)}, осталось ${rub(totals.toAgents)}</span><strong>${rub(agentTotal)}</strong></div><b>−</b><div><span>Налог, комиссии и другие расходы</span><strong>${rub(otherCosts)}</strong></div><b>=</b><div class="flow-accent"><span>Остаётся мне</span><strong>${rub(totals.mineNet)}</strong></div></div>
    ${cardSection}
    <section class="panel pay-panel"><div class="panel-head"><h3>Учебные центры</h3><small>Долги за месяц и накопительный остаток</small></div><div class="table-wrap"><table><thead><tr><th>Центр</th><th class="right">Перечислить в УЦ</th><th class="right">УЦ должен мне за месяц</th><th class="right">Мои деньги в УЦ</th><th class="right">Клиенты не оплатили</th></tr></thead><tbody>${centerRows || '<tr><td colspan="5">Пока нет расчётов</td></tr>'}</tbody><tfoot><tr><th>Итого</th><th class="right">${rub(totals.toCenter)}</th><th class="right">${rub(totals.centersOwe)}</th><th class="right">${rub(depositTotal)}</th><th class="right">${rub(totals.clientsUnpaid)}</th></tr></tfoot></table></div></section>
    <section class="panel pay-panel"><div class="panel-head"><h3>Агентские по всем сделкам</h3><small>Оплата агенту из ваших денег учитывается и при оплате клиента в УЦ</small></div><div class="table-wrap"><table><thead><tr><th>Агент</th><th class="right">Начислено за месяц</th><th class="right">Уже выплачено</th><th class="right">Осталось выплатить</th><th class="right">Из них по сделкам с УЦ</th></tr></thead><tbody>${agentRows || '<tr><td colspan="5">Агентских за этот месяц нет</td></tr>'}</tbody><tfoot><tr><th>Итого</th><th class="right">${rub(agentTotal)}</th><th class="right">${rub(agentPaid)}</th><th class="right">${rub(totals.toAgents)}</th><th class="right">${rub(centerAgentsDue)}</th></tr></tfoot></table></div></section>
    <section class="panel pay-panel"><div class="panel-head"><h3>Сделки с УЦ и агентские из ваших денег</h3><small>Клиент заплатил в УЦ, агенту платите вы</small></div><div class="table-wrap"><table><thead><tr><th>Дата</th><th>Клиент</th><th>УЦ</th><th class="right">Оплата клиента</th><th class="right">Закуп / доля УЦ</th><th class="right">Моя доля</th><th class="right">Агенту</th><th>Оплата агенту</th><th class="right">Чистыми мне</th></tr></thead><tbody>${agentCenterRows || '<tr><td colspan="9">Таких сделок за месяц нет</td></tr>'}</tbody></table></div></section>`;
}
function renderDocuments() {
  const reminders = state.documents.map(x => documentReminder(x, state.today)).filter(Boolean)
    .sort((a,b) => a.expires_on.localeCompare(b.expires_on));
  const documentRows = [...reminders, ...state.documents.filter(x => x.annulled_at)];
  const rows = documentRows.length ? documentRows.map(doc => `<tr><td><strong>${escape(doc.title)}</strong><span class="muted">${escape(doc.notes)}</span></td><td>${escape(clientName(doc.client_id))}</td><td>${escape(recipient(doc))}</td><td>${prettyDate(doc.expires_on)}</td><td>${doc.annulled_at ? '—' : prettyDate(doc.remind_on)}</td><td><span class="status ${doc.annulled_at ? 'muted-status' : doc.reminder_done ? 'good' : doc.overdue ? 'late' : doc.visible ? 'warn' : ''}">${doc.annulled_at ? 'Аннулирован' : doc.reminder_done ? 'Выполнено' : doc.overdue ? 'Просрочен' : doc.visible ? 'Напомнить' : 'Ожидает'}</span></td><td class="right">${doc.annulled_at ? 'Через сделку' : `<button class="button small secondary" data-edit="documents:${doc.id}">Открыть</button>`}</td></tr>`).join('')
    : `<tr><td colspan="7">${empty('Документов пока нет', 'Добавьте документ и дату окончания — CRM рассчитает напоминание за 6 месяцев.', '<button class="button primary" data-new="documents">Добавить документ</button>')}</td></tr>`;
  return `${heading('Документы', 'У одной сделки может быть несколько документов с разными сроками.', '<button class="button primary" data-new="documents">Добавить документ</button>')}<div class="panel"><div class="table-wrap"><table><thead><tr><th>Документ</th><th>Заказчик</th><th>Кому выдан</th><th>Окончание</th><th>Напомнить с</th><th>Состояние</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}
function renderCalendar() {
  const [year, month] = selectedMonth.split('-').map(Number);
  const first = new Date(Date.UTC(year, month - 1, 1));
  const start = (first.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells = [];
  const events = new Map();
  const addEvent = (day, label, kind, document=null) => {
    if (day?.slice(0,7) !== selectedMonth) return;
    const list = events.get(day) || [];
    list.push({ label, kind, document });
    events.set(day, list);
  };
  for (const task of state.tasks.filter(x => !x.done && !x.cancelled_by_deal)) addEvent(task.due_on, task.title, 'task');
  for (const doc of state.documents.filter(x => !x.reminder_done && !x.annulled_at)) {
    const info = documentReminder(doc, state.today);
    addEvent(info?.remind_on, `Напомнить: ${doc.title}`, 'document', doc);
    addEvent(doc.expires_on, `Срок: ${doc.title}`, 'expiry');
  }
  for (let position = 0; position < Math.ceil((start + daysInMonth) / 7) * 7; position++) {
    const day = position - start + 1;
    if (day < 1 || day > daysInMonth) { cells.push('<div class="calendar-day outside"></div>'); continue; }
    const key = `${selectedMonth}-${String(day).padStart(2,'0')}`;
    const items = events.get(key) || [];
    cells.push(`<div class="calendar-day ${key === state.today ? 'today' : ''}"><strong>${day}</strong>${items.map(x => x.document ? `<details class="calendar-reminder"><summary>${escape(x.label)}</summary>${reminderLines(x.document)}</details>` : `<span class="calendar-event ${x.kind}" title="${escape(x.label)}">${escape(x.label)}</span>`).join('')}</div>`);
  }
  const tasks = state.tasks.filter(x => !x.cancelled_by_deal && x.due_on.slice(0,7) === selectedMonth).sort((a,b) => a.due_on.localeCompare(b.due_on));
  const taskList = tasks.length ? tasks.map(task => `<div class="task"><div class="task-info"><strong>${escape(task.title)}</strong><small>${task.client_id ? escape(clientName(task.client_id)) + ' · ' : ''}${escape(task.notes || '')}</small></div><span class="task-date">${prettyDate(task.due_on)}</span><span class="status ${task.done ? 'good' : ''}">${task.done ? 'Выполнено' : 'Ожидает'}</span><button class="button small secondary" data-edit="tasks:${task.id}">Открыть</button></div>`).join('')
    : empty('Задач на этот месяц нет', 'Добавьте дату, когда нужно связаться с клиентом или проверить сделку.');
  return `${heading('Календарь', 'Задачи и сроки документов в выбранном месяце.', '<button class="button primary" data-new="tasks">Добавить задачу</button>')}
    <section class="panel"><div class="panel-head"><h3>${monthName(selectedMonth)}</h3><small>Напоминания по документам и ваши задачи</small></div><div class="calendar-grid">${['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(x=>`<div class="calendar-weekday">${x}</div>`).join('')}${cells.join('')}</div></section>
    <section class="panel"><div class="panel-head"><h3>Задачи месяца</h3><small>${tasks.length}</small></div><div class="panel-body">${taskList}</div></section>`;
}
function renderMoney() {
  const { settlements } = summarize(state.deals, state.movements, selectedMonth);
  const balances = settlements.filter(x => x.deposit !== 0).map(x => `<tr><td>${centerBadge(x.center)}</td><td class="right"><strong>${rub(x.deposit)}</strong></td></tr>`).join('');
  const monthMovements = state.movements.filter(x => x.moved_on.slice(0,7) === selectedMonth)
    .sort((a,b) => b.moved_on.localeCompare(a.moved_on) || b.id - a.id);
  const groups = new Map();
  for (const movement of monthMovements) {
    const group = groups.get(movement.center) || { center:movement.center, count:0, closed:0, amount:0 };
    group.count++;
    group.closed += Number(Boolean(movement.closed));
    group.amount += Number(movement.amount);
    groups.set(movement.center, group);
  }
  const allClosed = monthMovements.length > 0 && monthMovements.every(x => x.closed);
  const groupCards = [...groups.values()].sort((a,b)=>a.center.localeCompare(b.center,'ru')).map(group => {
    const closed = group.count === group.closed;
    return `<div class="reconcile-card ${closed ? 'closed' : 'open'}">${centerBadge(group.center)}<span class="reconcile-meta">${group.count} операций · ${rub(group.amount)}</span><span class="status ${closed ? 'good' : 'warn'}">${closed ? 'Отчёт принят УЦ' : 'Ожидает сверки'}</span><button type="button" class="button small ${closed ? 'secondary' : 'quiet'}" data-close-movements="${escape(group.center)}" data-close-value="${closed ? '0' : '1'}">${closed ? 'Вернуть в работу' : 'Отметить подтверждённым'}</button></div>`;
  }).join('');
  const rows = monthMovements.map(item => `<tr><td>${prettyDate(item.moved_on)}</td><td>${centerBadge(item.center)}</td><td>${escape(item.operation)}</td><td class="right"><strong class="${item.amount < 0 ? 'negative' : ''}">${item.amount > 0 ? '+' : ''}${rub(item.amount)}</strong></td><td>${escape(item.notes)}${item.affects_balance === 0 ? '<span class="muted">Архивная строка: не входит в текущий остаток</span>' : ''}</td><td><span class="status ${item.closed ? 'good' : 'warn'}">${item.closed ? 'Принято' : 'Открыто'}</span></td><td class="right"><button class="button small secondary" data-edit="movements:${item.id}">Открыть</button></td></tr>`).join('');
  return `${heading('Движение денег с УЦ', 'Сверка с учебными центрами по месяцам. Подтверждение отчёта не меняет денежный остаток.', '<button class="button primary" data-new="movements">Добавить движение</button>')}
    <div class="movement-toolbar"><label>Месяц движения<input id="movement-month" type="month" value="${selectedMonth}"></label><span class="status ${allClosed ? 'good' : 'warn'}">${allClosed ? 'Месяц закрыт' : 'Месяц открыт'}</span>${monthMovements.length ? `<button type="button" class="button small secondary" data-close-movements="*" data-close-value="${allClosed ? '0' : '1'}">${allClosed ? 'Открыть весь месяц' : 'Подтвердить весь месяц'}</button>` : ''}</div>
    <div class="reconcile-grid">${groupCards || empty('Нет движений за этот месяц', 'Выберите другой месяц или добавьте операцию.')}</div>
    <div class="two-col"><section class="panel"><div class="panel-head"><h3>Мои деньги в УЦ</h3><small>Накопительный остаток</small></div><div class="table-wrap"><table><thead><tr><th>Учебный центр</th><th class="right">Остаток</th></tr></thead><tbody>${balances || '<tr><td colspan="2">Движений пока нет</td></tr>'}</tbody></table></div></section><section class="panel"><div class="panel-head"><h3>Как работает сверка</h3></div><div class="panel-body"><p>После подтверждения месячного отчёта учебным центром отметьте центр как принятый. Отметка показывает факт согласования и не меняет суммы. Выплаты и зачёты вносите отдельными движениями.</p></div></section></div>
    <section class="panel"><div class="panel-head"><h3>Операции за ${monthName(selectedMonth)}</h3><small>${monthMovements.length}</small></div><div class="table-wrap"><table><thead><tr><th>Дата</th><th>Учебный центр</th><th>Операция</th><th class="right">Изменение</th><th>Комментарий</th><th>Сверка</th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="7">${empty('Операций пока нет', 'Добавьте пополнение, зачёт или вывод.')}</td></tr>`}</tbody></table></div></section>`;
}

function input(label, name, value = '', type = 'text', extra = '') {
  return `<div class="field ${extra.includes('wide') ? 'wide' : ''}"><label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" type="${type}" value="${escape(value)}" ${extra.replace('wide','')}></div>`;
}
function textarea(label, name, value = '') {
  return `<div class="field wide"><label for="f-${name}">${label}</label><textarea id="f-${name}" name="${name}">${escape(value)}</textarea></div>`;
}
function select(label, name, value, options) {
  return `<div class="field"><label for="f-${name}">${label}</label><select id="f-${name}" name="${name}">${options.map(([key,label]) => `<option value="${escape(key)}" ${String(value ?? '') === String(key) ? 'selected' : ''}>${escape(label)}</option>`).join('')}</select></div>`;
}
function checks(items, record, title = 'Этапы и оплаты') {
  return `<div class="form-section"><h3>${title}</h3><div class="check-grid">${items.map(([key,label]) => `<label class="check"><input type="checkbox" name="${key}" ${record[key] ? 'checked' : ''}>${label}</label>`).join('')}</div></div>`;
}
function clientPicker(label, clientId, required = false) {
  const client = state.clients.find(x => x.id === Number(clientId));
  return `<div class="field client-picker"><label for="f-client-query">${label}</label><input id="f-client-query" name="client_query" type="search" value="${escape(client?.full_name || '')}" placeholder="Введите фамилию или название" autocomplete="off" ${required ? 'required' : ''}><input type="hidden" name="client_id" value="${client?.id || ''}"><div id="client-suggestions" class="client-suggestions" hidden></div></div>`;
}
function dealForm(item = {}) {
  const mine = item.flow !== 'center';
  const paymentDate = Object.hasOwn(item, 'payment_received_on') ? item.payment_received_on : '';
  const choices = centers.map(([name,icon]) => `<button type="button" class="center-choice ${item.center === name ? 'selected' : ''}" data-center-choice="${escape(name)}"><img src="/assets/${icon}.svg" alt=""><span>${escape(name)}</span></button>`).join('');
  const share = item.source_share ?? (item.client_amount ? dealFigures(item).share : 0);
  const net = item.source_net ?? (item.client_amount ? dealFigures(item).net : 0);
  const financial = mine
    ? `${input('Перечислить в УЦ, ₽','to_center',item.to_center,'number','min="0" step="0.01"')}${input('Прочие расходы, ₽','expenses',item.expenses,'number','min="0" step="0.01"')}${textarea('Комментарий к расходам','expenses_note',item.expenses_note)}<input type="hidden" name="payout_method" value=""><input type="hidden" name="commission" value="0"><input type="hidden" name="tax" value="0">`
    : `${input('Фикс в УЦ, ₽','to_center',item.to_center,'number','min="0" step="0.01"')}${select('Как получаю деньги','payout_method',item.payout_method,[['','Не указано'],['По ГПХ (с НДФЛ)','По ГПХ (с НДФЛ)'],['Вывод на карту','Вывод на карту'],['Оплата в другой УЦ','Оплата в другой УЦ'],['Оставить депозитом','Оставить депозитом']])}${input('Комиссия за вывод, ₽','commission',item.commission,'number','min="0" step="0.01" readonly')}${input('НДФЛ, ₽','tax',item.tax,'number','min="0" step="0.01" readonly')}<input type="hidden" name="expenses" value="0"><input type="hidden" name="expenses_note" value="">`;
  const paymentChecks = mine
    ? [['center_paid','В УЦ оплачено / зачтено'],['agent_paid','Агенту выплачено']]
    : [['client_paid_center','Клиент оплатил в УЦ'],['center_settled','УЦ рассчитался со мной'],['agent_paid','Агенту выплачено']];
  const stages = [['sent_to_work','Отправил в работу'],['portal_access','Доступ на портал'],['scan_received','Получил скан'],['doc_sent','Документ отправлен'],['doc_received','Документ получен']];
  return `<div class="deal-flow-head"><strong>${mine ? 'Клиент платит вам' : 'Клиент платит в учебный центр'}</strong><span>${mine ? 'Как на листе «Сделки»' : 'Как на листе «Демо-центр Б и Демо-партнёр А»'}</span></div>
    <div class="form-section center-section"><h3>Учебный центр</h3><div class="center-choices">${choices}</div></div>
    <div class="form-grid"><input type="hidden" name="flow" value="${mine ? 'mine' : 'center'}"><input type="hidden" name="counterparty" value="${escape(item.counterparty || '')}">
      ${clientPicker('Клиент *',item.client_id,true)}${input('Дата сделки / счёта *','paid_date',item.paid_date || state.today,'date','required')}
      <section class="field wide" id="order-contacts" hidden></section>
      ${input('Фактическая дата оплаты клиента','payment_received_on',paymentDate,'date')}
      <p class="form-help">Если счёт выставлен, но клиент ещё не заплатил, оставьте дату фактической оплаты пустой. Деньги попадут в итог месяца этой даты.</p>
      <p class="form-help">Введите фамилию и выберите найденного клиента. Если его ещё нет, новая карточка создастся при сохранении сделки.</p>
      ${input('Учебный центр *','center',item.center,'text','required list="centers"')}
      ${select('Тип нового клиента','new_kind','person',kinds)}${item.id?'':'<button id="create-org" class="button secondary" type="button">Создать организацию</button>'}
      <section class="field wide" id="deal-people"><h3>С кем общаться</h3><div id="deal-contact"></div>${learnerEditor()}</section>
      ${item.id?`<section class="field wide"><h3>Документы сделки</h3>${relatedDocs(state.documents.filter(d=>d.deal_id===item.id))}<button type="button" class="button small secondary" data-deal-doc>Добавить документ</button></section>`:''}${input('Программа / направление','direction',item.direction,'text','list="directions"')}${input('Агент','agent',item.agent,'text','list="agents"')}
      ${input('Сумма от клиента, ₽','client_amount',item.client_amount,'number','min="0" step="0.01"')}${select('Модель расчёта','model',item.model || 'fixed',[['fixed','Фикс'],['percent','Процент']])}${input('Мой процент','percent',item.percent,'number','min="0" max="100" step="0.01"')}
      ${financial}${input('Агентские, ₽','agent_fee',item.agent_fee,'number','min="0" step="0.01"')}
      <div class="deal-preview"><div><span>Моя доля</span><strong id="preview-share">${rub(share)}</strong></div><div><span>Остаётся мне</span><strong id="preview-net">${rub(net)}</strong></div></div>
      ${mine ? '' : '<p class="form-help">Когда УЦ перечислит вам деньги, отметьте расчёт здесь и добавьте выплату со знаком минус во вкладке «Движение денег».</p>'}
      ${checks(paymentChecks,item,'Оплаты и расчёты')}${checks(stages,item,'Этапы документов')}
      ${select('ФРДО','frdo_status',item.frdo_status || (item.frdo_checked ? 'Да' : 'Нет'),[['Нет','Нет'],['Да','Да'],['Не требуется','Не требуется']])}
      ${input('Дата выдачи документа УЦ','doc_issued_date',item.doc_issued_date,'date')}${input('Дата отправки документа','doc_sent_date',item.doc_sent_date,'date')}${input('Трек-номер','tracking_number',item.tracking_number)}${input('Дата получения готового документа','doc_received_date',item.doc_received_date,'date')}
      <p class="form-help">Эти даты нужны только для истории. Они не меняют этапы и денежные расчёты автоматически; этап «Документ получен» отмечается отдельно.</p>${textarea('Комментарий по сделке','notes',item.notes)}
    </div>`;
}
function formFor(kind, item = {}) {
  if (kind === 'clients') return `<div class="form-grid">${select('Тип клиента','kind',item.kind ?? 'person',item.id?[['','Уточнить тип'],...kinds]:kinds)}${input('Имя / название клиента *','full_name',item.full_name,'text','required wide')}${input('Телефон','phone',item.phone,'tel')}${input('Электронная почта','email',item.email,'email')}${orgFields(item)}${textarea('Адрес для отправки документов','mailing_address',item.mailing_address)}${input('Папка клиента · путь из Проводника или ссылка Облака Mail','cloud_url',item.cloud_url,'text','wide placeholder="O:\\Рабочая\\КЛИЕНТЫ\\…"')}${textarea('Мои комментарии','notes',item.notes)}<section class="wide" id="customer-contacts"><h3>Контактные лица</h3><div id="contact-rows">${JSON.parse(item.contacts||'[]').map(c=>contactRow(c,c.primary)).join('')}</div><button type="button" class="button small secondary" data-add-contact>+ Контакт</button></section></div>`;
  if (kind === 'documents') return `<div class="form-grid">${clientPicker('Заказчик *',item.client_id,true)}<div id="document-deal"></div><div id="document-person"></div>${input('Кому выдан','recipient',item.recipient,'text','list="recipient-list" placeholder="Слушатель не указан"')}<datalist id="recipient-list"></datalist>${input('Название документа *','title',item.title,'text','required')}${input('Дата окончания *','expires_on',item.expires_on,'date','required')}${textarea('Примечание','notes',item.notes)}${checks([['reminder_done','Напоминание выполнено']],item,'Напоминание')}</div>`;
  if (kind === 'tasks') return `<div class="form-grid">${input('Задача *','title',item.title,'text','required wide')}${input('Дата *','due_on',item.due_on || state.today,'date','required')}${clientPicker('Клиент',item.client_id)}${select('Сделка (необязательно)','deal_id',item.deal_id,[['','Без привязки'], ...state.deals.filter(x => !x.cancelled_at).map(x => [x.id,`${x.paid_date} · ${clientName(x.client_id)} · ${x.center}`])])}${textarea('Примечание','notes',item.notes)}${checks([['done','Задача выполнена']],item,'Состояние')}</div>`;
  if (kind === 'movements') return `<div class="form-grid">${input('Дата *','moved_on',item.moved_on || state.today,'date','required')}${input('Учебный центр *','center',item.center,'text','required list="centers"')}${select('Операция *','operation',item.operation,[['','Выберите операцию'],['Остаток с прошлого месяца','Остаток с прошлого месяца'],['Пополнение депозита','Пополнение депозита'],['Моя доля осталась в УЦ','Моя доля осталась в УЦ'],['Зачтено за сделку','Зачтено за сделку'],['Выплата мне','Выплата мне'],['Прочее','Прочее']])}${input('Изменение депозита, ₽ *','amount',item.amount,'number','required step="0.01" placeholder="Плюс или минус"')}${textarea('Комментарий','notes',item.notes)}</div>`;
  return dealForm(item);
}
function showClientSuggestions(query) {
  const box = $('#client-suggestions');
  if (!box) return;
  const found = query.trim() ? state.clients.filter(x => customerMatches(x,query)).slice(0, 10) : [];
  box.innerHTML = found.map(x => `<button type="button" data-select-client="${x.id}">${escape(x.full_name)}${contactMatch(x,query)?' · Контакт: '+escape(contactText(contactMatch(x,query))):''}</button>`).join('');
  box.hidden = !found.length;
}
function syncDealFields(changed = '') {
  const form = $('#editor-form');
  if (editing?.kind !== 'deals' || !form.elements.center) return;
  const field = name => form.elements[name];
  const center = field('center').value.trim();
  if (changed === 'center') {
    field('model').value = center === 'Демо-центр Б' ? 'percent' : 'fixed';
    field('percent').value = center === 'Демо-центр Б' ? '35' : '';
    if (field('flow').value === 'center')
      field('payout_method').value = center === 'Демо-центр Б' ? 'По ГПХ (с НДФЛ)' : '';
  }
  const amount = Number(field('client_amount').value || 0);
  const toCenter = Number(field('to_center').value || 0);
  const percent = Number(field('percent').value || 0);
  const share = field('model').value === 'percent' ? Math.round(amount * percent / 100) : amount - toCenter;
  const payout = field('payout_method').value;
  field('commission').value = field('flow').value === 'center' && payout === 'Вывод на карту' ? (Math.round(share * 6) / 100).toFixed(2) : '0';
  field('tax').value = field('flow').value === 'center' && payout === 'По ГПХ (с НДФЛ)' ? (Math.round(share * 15) / 100).toFixed(2) : '0';
  const agent = Number(field('agent_fee').value || 0);
  const expenses = Number(field('expenses').value || 0);
  const net = share - agent - expenses - Number(field('commission').value) - Number(field('tax').value);
  $('#preview-share').textContent = rub(share);
  $('#preview-net').textContent = rub(net);
  document.querySelectorAll('[data-center-choice]').forEach(button =>
    button.classList.toggle('selected', button.dataset.centerChoice === center));
}
function openEditor(kind, id = null, preset = {}) {
  if (kind === 'documents' && !state.clients.length) {
    toast('Сначала добавьте клиента.'); view = 'clients'; render(); return;
  }
  const item = id ? state[kind].find(x => x.id === Number(id))
    : kind === 'deals' ? { flow:view === 'deals_center' ? 'center' : 'mine', ...preset } : preset;
  if (id && !item) return toast('Запись не найдена.');
  editing = { kind, id, archived: Boolean(item?.source_book), progressEdited:false, roster:kind==='deals'?[...roster(item)]:[] };
  const titles = { clients:'клиента', deals:'сделку', documents:'документ', movements:'движение денег', tasks:'задачу' };
  const title = $('#dialog-title');
  const subtitle = $('#dialog-subtitle');
  const status = $('#dialog-state');
  subtitle.textContent = '';
  status.textContent = '';
  if (kind === 'deals' && id) {
    title.textContent = clientName(item.client_id);
    subtitle.textContent = `Сделка от ${prettyDate(item.paid_date)} · ${item.center?.trim() || 'УЦ не указан'}`;
    if (editing.archived) status.textContent = 'Этапы и даты сделки · Суммы из Excel защищены';
  } else if (kind === 'deals') {
    title.textContent = 'Новая сделка';
  } else {
    title.textContent = `${editing.archived ? 'Архивная' : id ? 'Изменить' : 'Добавить'} ${titles[kind]}`;
  }
  subtitle.hidden = !subtitle.textContent;
  status.hidden = !status.textContent;
  $('#dialog-fields').innerHTML = formFor(kind, item);
  refreshPeopleFields(item);
  if(kind==='clients') updateKind();
  const centerValues = [...new Set([...state.deals.map(x=>x.center),...state.movements.map(x=>x.center)])].filter(Boolean);
  const agentValues = [...new Set(state.deals.map(x=>x.agent))].filter(Boolean);
  const directions = [...new Set(state.deals.map(x=>x.direction))].filter(Boolean);
  $('#dialog-fields').insertAdjacentHTML('beforeend', `<datalist id="centers">${centerValues.map(x=>`<option value="${escape(x)}">`).join('')}</datalist><datalist id="agents">${agentValues.map(x=>`<option value="${escape(x)}">`).join('')}</datalist><datalist id="client-types"><option value="Физлицо"><option value="Юрлицо"></datalist><datalist id="directions">${directions.map(x=>`<option value="${escape(x)}">`).join('')}</datalist>`);
  $('#editor-form button[type="submit"]').hidden = editing.archived && kind !== 'deals';
  $('#delete-deal').hidden = kind !== 'deals' || !id;
  if (editing.archived) {
    $('#dialog-fields').insertAdjacentHTML('afterbegin', `<div class="hint">Источник: «${escape(item.source_book)}», лист «${escape(item.source_sheet || 'Движение денег с УЦ')}», строка ${item.source_row}. ${kind === 'deals' ? 'Этапы, даты и комментарий можно менять; денежные поля сохранены по Excel.' : 'Запись открыта для просмотра.'}</div>`);
    $('#dialog-fields').querySelectorAll('input,select,textarea').forEach(field => field.disabled = true);
    $('#dialog-fields').querySelectorAll('[data-center-choice]').forEach(button => button.disabled = true);
    if (kind === 'deals') {
      const editable = ['sent_to_work','portal_access','scan_received','frdo_status','doc_sent','doc_received',
        'center_paid','client_paid_center','center_settled','agent_paid','payment_received_on','doc_issued_date',
        'doc_sent_date','doc_received_date','tracking_number','notes','learner_names','training_contact'];
      for (const name of editable) if ($('#editor-form').elements[name]) $('#editor-form').elements[name].disabled = false;
    }
    if(kind==='deals')$('#group-editor').querySelectorAll('input,select,textarea').forEach(el=>el.disabled=false);
  } else if (kind === 'deals') syncDealFields();
  $('#editor').dataset.dirty='';
  $('#editor').showModal();
}
async function saveEditor(event) {
  event.preventDefault();
  if (editing?.archived && editing.kind !== 'deals') return;
  const form = $('#editor-form');
  if (!form.reportValidity()) return;
  const people = editing.kind==='deals' && !$('#deal-people').hidden ? {
    learners:editing.roster.map(p=>p.name), roster:editing.roster,
    training_contact:form.elements.training_contact.value
  } : {};
  if (editing.archived && editing.kind === 'deals') {
    const keys = ['sent_to_work','portal_access','scan_received','doc_sent','doc_received',
      'center_paid','client_paid_center','center_settled','agent_paid'];
    const flags = Object.fromEntries(keys.filter(key => form.elements[key])
      .map(key => [key, Boolean(form.elements[key].checked)]));
    try {
      await api(`/api/deals/${editing.id}/progress`, 'PATCH', { flags, ...people, people_only:!editing.progressEdited && !!people.learners,
        frdo_status:form.elements.frdo_status.value,
        payment_received_on:form.elements.payment_received_on.value,
        doc_issued_date:form.elements.doc_issued_date.value,
        doc_sent_date:form.elements.doc_sent_date.value,
        doc_received_date:form.elements.doc_received_date.value,
        tracking_number:form.elements.tracking_number.value,
        notes:form.elements.notes.value });
      $('#editor').close();
      toast('Этапы сделки сохранены.');
      await reload();
    } catch (error) { toast(error.message); }
    return;
  }
  const data = Object.fromEntries(new FormData(form).entries());
  Object.assign(data,people);
  if(editing.kind==='clients' && data.kind==='org'){
    if(duplicateChoices().length && !$('#separate-org')?.checked){showDuplicates();$('#org-matches').scrollIntoView();return;}
    const common=$('#common-channels');
    data.org_profile=Object.fromEntries(legalFields.map(([k])=>[k,data[k]||'']));
    for(const key of ['phone','email']){
      const list=readChannels(common,key);data.org_profile[key+'s']=list;data[key]=list[0]?.value||'';
    }
    const rows=[...form.querySelectorAll('.contact-row')];
    data.contacts=rows.map(row=>Object.assign({
      id:row.dataset.contactId,phones:readChannels(row,'phone'),emails:readChannels(row,'email'),
      phone:readChannels(row,'phone')[0]?.value||'',email:readChannels(row,'email')[0]?.value||'',primary:rows.length===1 || row.querySelector('[type=radio]').checked
    },Object.fromEntries([...row.querySelectorAll('[data-contact-field]')].map(el=>[el.dataset.contactField,el.value]))));
  }
  if(editing.kind==='documents' && data.document_person) data.recipient_id=data.document_person;
  if ('client_query' in data) {
    const typed = data.client_query.trim();
    if (!data.client_id && typed) {
      const exact = state.clients.filter(x => x.full_name.toLocaleLowerCase('ru-RU') === typed.toLocaleLowerCase('ru-RU'));
      if (exact.length) return toast('Выберите клиента из найденного списка.');
    }
    if (typed && !data.client_id && editing.kind === 'deals' && !editing.id)
      {
        if(data.new_kind==='org'){startOrg();return;}
        data.client_name = typed;
      }
    else if (typed && !data.client_id) return toast('Выберите клиента из найденного списка.');
    delete data.client_query;
  }
  if(editing.kind==='deals'){
    const old=state.deals.find(d=>d.id===Number(editing.id));
    const kind=customer(data.client_id)?.kind ?? data.new_kind;
    data.client_type=old && old.client_id===Number(data.client_id)?old.client_type:({org:'Юрлицо',person:'Физлицо'}[kind]||'');
    if(old && old.client_id!==Number(data.client_id) && !people.learners) Object.assign(data,{learners:[],training_contact:''});
  }
  if (editing.kind === 'deals' && data.client_id && !data.counterparty)
    data.counterparty = clientName(data.client_id);
  const flagKeys = editing.kind === 'deals'
    ? ['client_paid_center','center_paid','center_settled','agent_paid','sent_to_work','portal_access','scan_received','doc_sent','doc_received']
    : editing.kind === 'documents' ? ['reminder_done'] : editing.kind === 'tasks' ? ['done'] : [];
  for (const key of flagKeys) data[key] = form.elements[key]?.checked || false;
  try {
    const result = await api(`/api/${editing.kind}${editing.id ? '/' + editing.id : ''}`, editing.id ? 'PUT' : 'POST', data);
    if(editing.kind==='clients' && draftDeal){await reload();returnDeal(result.id);return;}
    if (editing.kind === 'clients') selectedClient = result.id;
    $('#editor').close();
    toast('Сохранено.');
    await reload();
  } catch (error) { toast(error.message); }
}
async function uploadPhoto(input) {
  const file = input.files?.[0];
  if (!file) return;
  if (!['image/jpeg','image/png'].includes(file.type) || file.size > 4_000_000) return toast('Нужен JPG или PNG меньше 4 МБ.');
  const reader = new FileReader();
  reader.onload = async () => {
    try { await api(`/api/clients/${input.dataset.photo}/photo`, 'POST', { mime:file.type, data:reader.result }); toast('Фото сохранено.'); await reload(); }
    catch (error) { toast(error.message); }
  };
  reader.readAsDataURL(file);
}

document.addEventListener('click', async event => {
  const btn=event.target.closest('button');
  if(btn?.matches('[data-org-deal]')){openEditor('deals',null,{client_id:Number(btn.dataset.orgDeal)});return;}
  if(btn?.matches('[data-org-add]')){openEditor('clients',Number(btn.dataset.orgAdd));$('[data-add-contact]').click();$('#contact-rows').lastElementChild.querySelector('input').focus();return;}
  if(btn?.matches('[data-copy]')){try{await navigator.clipboard.writeText(btn.dataset.copy);toast('Скопировано.');}catch{toast('Выделите значение и скопируйте его.');}return;}
  if(btn?.matches('[data-existing-org]')){$('#editor').close();selectedClient=Number(btn.dataset.existingOrg);render();return;}
  if(btn?.matches('[data-use-org]')){returnDeal(Number(btn.dataset.useOrg));return;}
  if(btn?.id==='create-org'){startOrg();return;}
  if(btn?.matches('[data-add-channel]')){const box=btn.closest('.channels');box.firstElementChild.insertAdjacentHTML('beforeend',channelLine(box.dataset.channels));return;}
  if(btn?.matches('[data-drop-channel]')){const line=btn.closest('.channel-line');if(line.parentElement.children.length===1)line.querySelectorAll('input').forEach(i=>i.value='');else line.remove();return;}
  if(btn?.matches('[data-add-person]')){const el=$('#person-name');if(el.value.trim()){newPeople([el.value.trim()]);el.value='';}return;}
  if(btn?.matches('[data-preview-names]')){
    const names=$('#paste-names').value.split(/\r?\n/).map(n=>n.trim()).filter(Boolean);
    $('#names-preview').innerHTML=names.map(n=>'<li>'+escape(n)+'</li>').join('');
    $('[data-accept-names]').hidden=!names.length;return;
  }
  if(btn?.matches('[data-accept-names]')){newPeople([...$('#names-preview').children].map(li=>li.textContent));$('#paste-names').value='';$('#names-preview').replaceChildren();btn.hidden=true;return;}
  if(btn?.matches('[data-remove-person]')){
    if(state.documents.some(d=>d.deal_id===Number(editing.id) && d.recipient_id===btn.dataset.removePerson)){
      $('#group-message').textContent='У слушателя есть документ в этой сделке. Сначала исправьте привязку документа.';return;
    }
    editing.roster=editing.roster.filter(p=>p.id!==btn.dataset.removePerson);drawGroup();$('#editor').dataset.dirty='1';return;
  }


  const folderButton = event.target.closest('[data-folder]');
  if (folderButton) {
    try { await api('/api/clients/'+folderButton.dataset.folder+'/open-folder','POST'); }
    catch (error) { toast(error.message); }
    return;
  }
  const quickDealFilter = event.target.closest('[data-deal-filter]');
  if (quickDealFilter) {
    dealStageFilter = quickDealFilter.dataset.dealFilter;
    render();
    return;
  }
  const saveComment = event.target.closest('[data-save-comment]');
  if (saveComment) {
    const id = Number(saveComment.dataset.saveComment);
    const note = saveComment.closest('.deal-comment')?.querySelector('textarea')?.value;
    if (note == null) return;
    saveComment.disabled = true;
    try {
      await api(`/api/deals/${id}/progress`, 'PATCH', { flags:{}, notes:note });
      toast('Комментарий сохранён.'); await reload();
    } catch (error) { saveComment.disabled = false; toast(error.message); }
    return;
  }
  const agentPaid = event.target.closest('[data-agent-paid]');
  if (agentPaid) {
    const deal = state.deals.find(x => x.id === Number(agentPaid.dataset.agentPaid));
    if (!deal) return toast('Сделка не найдена.');
    agentPaid.disabled = true;
    try {
      await api(`/api/deals/${deal.id}/progress`, 'PATCH', { field:'agent_paid', value:!Boolean(deal.agent_paid) });
      await reload();
    } catch (error) { agentPaid.disabled = false; toast(error.message); }
    return;
  }
  const stageToggle = event.target.closest('[data-stage-toggle]');
  if (stageToggle) {
    const [id, field] = stageToggle.dataset.stageToggle.split(':');
    const deal = state.deals.find(x => x.id === Number(id));
    if (!deal) return toast('Сделка не найдена.');
    stageToggle.disabled = true;
    try {
      await api(`/api/deals/${id}/progress`, 'PATCH', { field, value:!Boolean(deal[field]) });
      await reload();
    } catch (error) { stageToggle.disabled = false; toast(error.message); }
    return;
  }
  const closeMovement = event.target.closest('[data-close-movements]');
  if (closeMovement) {
    closeMovement.disabled = true;
    try {
      await api('/api/movements/close', 'PATCH', { month:selectedMonth,
        center:closeMovement.dataset.closeMovements, closed:closeMovement.dataset.closeValue === '1' });
      await reload();
    } catch (error) { closeMovement.disabled = false; toast(error.message); }
    return;
  }
  if(event.target.closest('[data-add-contact]')){
    $('#contact-rows').insertAdjacentHTML('beforeend',contactRow({},!$('#contact-rows').children.length));return;
  }
  if(event.target.closest('[data-remove-contact]')){event.target.closest('.contact-row').remove();return;}
  if(event.target.closest('[data-deal-doc]')){
    const deal=state.deals.find(d=>d.id===Number(editing.id));
    if($('#editor').dataset.dirty==='1') return toast('Сначала сохраните изменения сделки.');
    $('#editor').close();openEditor('documents',null,{deal_id:deal.id,client_id:deal.client_id});return;
  }
  const centerChoice = event.target.closest('[data-center-choice]');
  if (centerChoice && !editing?.archived) {
    $('#editor-form').elements.center.value = centerChoice.dataset.centerChoice;
    syncDealFields('center');
    return;
  }
  const clientChoice = event.target.closest('[data-select-client]');
  if (clientChoice) {
    const client = state.clients.find(x => x.id === Number(clientChoice.dataset.selectClient));
    $('#f-client-query').value = client.full_name;
    $('#editor-form').elements.client_id.value = client.id;
    refreshPeopleFields();
    $('#client-suggestions').hidden = true;
    return;
  }
  if (event.target.closest('[data-edit-balances]')) {
    const sameMonth = state.settings.card_month === selectedMonth;
    $('#card-balance').value = sameMonth ? state.settings.card_balance || '' : '';
    $('#unstarted-money').value = sameMonth ? state.settings.unstarted_clients_money || '' : '';
    $('#balance-error').textContent = '';
    $('#balances-editor').showModal();
    $('#card-balance').focus();
    $('#card-balance').select();
    return;
  }
  const nav = event.target.closest('[data-view]');
  if (nav) { view = nav.dataset.view; render(); return; }
  const create = event.target.closest('[data-new]');
  if (create) return openEditor(create.dataset.new);
  const edit = event.target.closest('[data-edit]');
  if (edit) { const [kind,id] = edit.dataset.edit.split(':'); return openEditor(kind, Number(id)); }
  const client = event.target.closest('[data-client]');
  if (client) { selectedClient = Number(client.dataset.client); render(); return; }
  const done = event.target.closest('[data-done]');
  if (done) {
    const doc = state.documents.find(x => x.id === Number(done.dataset.done));
    try { await api(`/api/documents/${doc.id}`, 'PUT', { ...doc, reminder_done:true }); toast('Напоминание выполнено.'); await reload(); }
    catch (error) { toast(error.message); }
  }
  const taskDone = event.target.closest('[data-task-done]');
  if (taskDone) {
    const task = state.tasks.find(x => x.id === Number(taskDone.dataset.taskDone));
    try { await api(`/api/tasks/${task.id}`, 'PUT', { ...task, done:true }); toast('Задача выполнена.'); await reload(); }
    catch (error) { toast(error.message); }
  }
});
document.addEventListener('change', async event => {
  if (editing?.kind === 'deals' && event.target.closest('#editor-form')) {
    const form = $('#editor-form');
    if (event.target.name === 'client_paid_center' && form.elements.payment_received_on)
      form.elements.payment_received_on.value = event.target.checked
        ? form.elements.payment_received_on.value || state.today : '';
    if (event.target.name === 'payment_received_on' && form.elements.flow.value === 'center')
      form.elements.client_paid_center.checked = Boolean(event.target.value);
  }
  if (event.target.matches('[data-frdo-status]')) {
    const select = event.target;
    select.disabled = true;
    try {
      await api(`/api/deals/${select.dataset.frdoStatus}/progress`, 'PATCH',
        { field:'frdo_status', value:select.value });
      await reload();
    } catch (error) { select.disabled = false; toast(error.message); }
    return;
  }
  if (event.target.matches('#photo-input')) uploadPhoto(event.target);
  if (event.target.matches('#deal-center-filter')) { dealCenterFilter = event.target.value; render(); }
  if (event.target.matches('#deal-stage-filter')) { dealStageFilter = event.target.value; render(); }
  if (event.target.matches('#movement-month')) {
    rememberMonth(event.target.value);
    $('#month').value = selectedMonth;
    render();
  }
});
document.addEventListener('input', event => {
  if (event.target.matches('#deal-search')) {
    dealSearchText = event.target.value;
    const cursor = event.target.selectionStart;
    render();
    const next = $('#deal-search'); next?.focus(); next?.setSelectionRange(cursor,cursor);
    return;
  }
  if (editing?.kind === 'deals' && !editing.archived && event.target.closest('#editor-form') &&
      ['center','model','client_amount','to_center','percent','payout_method','agent_fee','expenses'].includes(event.target.name)) {
    syncDealFields(event.target.name);
  }
  if (event.target.matches('#f-client-query')) {
    $('#editor-form').elements.client_id.value = '';
    if(editing.kind==='deals') editing.roster=[];
    refreshPeopleFields();
    showClientSuggestions(event.target.value);
    return;
  }
  if (event.target.matches('#client-search')) {
    searchText = event.target.value;
    const start = event.target.selectionStart;
    render();
    const next = $('#client-search'); next?.focus(); next?.setSelectionRange(start,start);
  }
});
$('#editor-form').addEventListener('input',event=>{
  $('#editor').dataset.dirty='1';
  if(editing?.kind==='clients' && ['full_name','inn'].includes(event.target.name))showDuplicates();
  if(event.target.id==='paste-names'){ $('[data-accept-names]').hidden=true;$('#names-preview').replaceChildren(); }
  if(editing?.archived && !event.target.closest('#group-editor') && !['learner_names','training_contact'].includes(event.target.name)) editing.progressEdited=true;
});
$('#editor-form').addEventListener('change',event=>{
  if(event.target.name==='previous_person' && event.target.value){editing.roster.push(state.participants.find(p=>p.id===event.target.value));drawGroup();$('#editor').dataset.dirty='1';}
  if(event.target.name==='document_person'){
    const p=state.participants.find(p=>p.id===event.target.value);const field=$('#f-recipient');field.value=p?.name||'';field.readOnly=Boolean(p);
  }
  if(event.target.name==='kind') updateKind();
  if(event.target.name==='new_kind') refreshPeopleFields();
  if(editing?.kind==='documents' && event.target.name==='deal_id') refreshPeopleFields({deal_id:event.target.value});
});
$('#month').addEventListener('change', event => { rememberMonth(event.target.value); render(); });
setInterval(() => {
  const calendarMonth = new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Moscow', year:'numeric', month:'2-digit' }).format(new Date());
  if (state.today && calendarMonth !== state.today.slice(0, 7)) reload().catch(error => toast(error.message));
}, 60_000);
$('#editor-form').addEventListener('submit', saveEditor);
function cancelEditor(){if(draftDeal)returnDeal();else $('#editor').close();}
$('#editor').addEventListener('cancel',e=>{if(draftDeal){e.preventDefault();returnDeal();}});
$('#close-dialog').addEventListener('click', cancelEditor);
$('#cancel-dialog').addEventListener('click', cancelEditor);
const deleteDialog = $('#delete-confirm');
const confirmDelete = $('#confirm-delete');
$('#delete-deal').addEventListener('click', () => {
  const deal = editing?.kind === 'deals' && state.deals.find(item => item.id === editing.id);
  if (!deal) return;
  deleteDialog.dataset.dealId = String(deal.id);
  $('#delete-question').textContent = `Удалить сделку «${clientName(deal.client_id)}» от ${prettyDate(deal.paid_date)}?`;
  $('#delete-error').hidden = true;
  deleteDialog.showModal();
});
deleteDialog.addEventListener('cancel', event => {
  if (confirmDelete.disabled) event.preventDefault();
});
confirmDelete.addEventListener('click', async () => {
  const cancelButton = deleteDialog.querySelector('[value="cancel"]');
  cancelButton.disabled = confirmDelete.disabled = true;
  try {
    await api(`/api/deals/${deleteDialog.dataset.dealId}`, 'DELETE');
  } catch (error) {
    $('#delete-error').textContent = error.message;
    $('#delete-error').hidden = false;
    return;
  } finally {
    cancelButton.disabled = confirmDelete.disabled = false;
  }
  deleteDialog.close();
  $('#editor').close();
  toast('Сделка удалена');
  try { await reload(); } catch (error) { toast(error.message); }
});
$('#close-balances').addEventListener('click', () => $('#balances-editor').close());
$('#cancel-balances').addEventListener('click', () => $('#balances-editor').close());
function readBalance(selector) {
  const raw = $(selector).value.trim().replace(/\s/g,'').replace(',', '.');
  if (raw && !/^\d+(\.\d{1,2})?$/.test(raw)) throw Error('Введите сумму в рублях, например 44 000,50.');
  return raw;
}
$('#balances-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!event.target.reportValidity()) return;
  try {
    await api('/api/settings/balances', 'PUT', { month:selectedMonth,
      card_balance:readBalance('#card-balance'), unstarted_clients_money:readBalance('#unstarted-money') });
    $('#balances-editor').close();
    toast('Остаток на карте сохранён.');
    await reload();
  } catch (error) { $('#balance-error').textContent = error.message; }
});
$('#backup-button').addEventListener('click', async () => {
  try { const result = await api('/api/backup','POST'); toast(`Копия сохранена: ${result.path}`); }
  catch (error) { toast(error.message); }
});
reload().catch(error => { $('#content').innerHTML = `<div class="hint">${escape(error.message)}</div>`; });
