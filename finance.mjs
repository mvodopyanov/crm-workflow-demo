export function money(value) {
  const n = Number(value || 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

export function monthOf(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(0, 7) : '';
}

export function dealPaymentDate(deal) {
  if (deal.flow === 'center' && !deal.client_paid_center) return '';
  if (Object.hasOwn(deal, 'payment_received_on')) return deal.payment_received_on || '';
  return deal.paid_date || '';
}

export function dealFollowUpReasons(deal) {
  const reasons = [];
  const frdo = deal.frdo_status || (deal.frdo_checked ? 'Да' : 'Нет');
  if (!dealPaymentDate(deal)) reasons.push('Клиент не оплатил');
  if (!deal.doc_received) reasons.push('Документ не получен');
  if (frdo === 'Нет') reasons.push('Нет в ФРДО');
  if (deal.flow === 'mine' && money(deal.to_center) > 0 && !deal.center_paid)
    reasons.push('Не оплачено в УЦ');
  if (money(deal.agent_fee) > 0 && !deal.agent_paid) reasons.push('Агенту не выплачено');
  if (deal.flow === 'center' && deal.client_paid_center && !deal.center_settled &&
      deal.payout_method !== 'Оставить депозитом') reasons.push('УЦ не рассчитался');
  return reasons;
}

export function dealListBuckets(deals, flow, month, stage = 'all', searching = false) {
  const matchingFlow = deals.filter(deal => deal.flow === flow);
  const active = matchingFlow.filter(deal => !deal.cancelled_at);
  const current = active.filter(deal =>
    monthOf(deal.paid_date) === month || monthOf(dealPaymentDate(deal)) === month);
  const carried = active.filter(deal => monthOf(deal.paid_date) &&
    monthOf(deal.paid_date) < month && monthOf(dealPaymentDate(deal)) !== month &&
    dealFollowUpReasons(deal).length > 0);
  const global = searching || stage !== 'all';
  return {
    current,
    listed: stage === 'cancelled' ? matchingFlow.filter(deal => deal.cancelled_at)
      : global ? active : current,
    carried: global ? [] : carried,
    global,
  };
}

export function shiftMonths(date, offset) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return '';
  const [year, month, day] = date.split('-').map(Number);
  if (new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) !== date) return '';
  const first = new Date(Date.UTC(year, month - 1 + offset, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, lastDay));
  return first.toISOString().slice(0, 10);
}

export function dealFigures(deal) {
  const amount = money(deal.client_amount);
  const toCenter = money(deal.to_center);
  const agent = money(deal.agent_fee);
  const expenses = money(deal.expenses);
  const commission = deal.flow === 'center' && deal.payout_method === 'Вывод на карту' && !deal.source_book
    ? money(shareForPayout(deal) * 0.06) : money(deal.commission);
  const tax = deal.flow === 'center' && deal.payout_method === 'По ГПХ (с НДФЛ)' && !deal.source_book
    ? money(shareForPayout(deal) * 0.15) : money(deal.tax);
  const calculatedShare = deal.model === 'percent'
    ? Math.round(amount * Number(deal.percent || 0) / 100)
    : amount - toCenter;
  const share = deal.source_share == null ? money(calculatedShare) : money(deal.source_share);
  const net = deal.source_net == null ? money(share - agent - expenses - commission - tax) : money(deal.source_net);
  const centerDue = deal.flow === 'mine' && !deal.center_paid ? toCenter : 0;
  const agentDue = !deal.agent_paid ? agent : 0;
  const centerOwes = deal.flow === 'center' && deal.client_paid_center && !deal.center_settled ? net : 0;
  const clientUnpaid = !dealPaymentDate(deal) ? (deal.flow === 'center' ? net : amount) : 0;
  return { amount, share, net, centerDue, agentDue, centerOwes, clientUnpaid };
}

function shareForPayout(deal) {
  const amount = money(deal.client_amount);
  return deal.model === 'percent'
    ? Math.round(amount * Number(deal.percent || 0) / 100)
    : money(amount - money(deal.to_center));
}

export function summarize(deals, movements, month) {
  const activeDeals = deals.filter(deal => !deal.cancelled_at);
  const selected = activeDeals.filter(deal => monthOf(dealPaymentDate(deal)) === month);
  const pending = activeDeals.filter(deal => monthOf(deal.paid_date) === month && !dealPaymentDate(deal));
  const totals = {
    count: selected.length, clientAmount: 0, mineNet: 0, toCenter: 0,
    toAgents: 0, centersOwe: 0, clientsUnpaid: 0,
  };
  const byCenter = new Map();
  for (const deal of selected) {
    const f = dealFigures(deal);
    totals.clientAmount += f.amount;
    totals.mineNet += f.net;
    totals.toCenter += f.centerDue;
    totals.toAgents += f.agentDue;
    totals.centersOwe += f.centerOwes;
    const key = deal.center || 'Без УЦ';
    const item = byCenter.get(key) || { center: key, due: 0, owes: 0, clientsUnpaid: 0 };
    item.due += f.centerDue;
    item.owes += f.centerOwes;
    byCenter.set(key, item);
  }
  for (const deal of pending) {
    const key = deal.center || 'Без УЦ';
    const item = byCenter.get(key) || { center:key, due:0, owes:0, clientsUnpaid:0 };
    const unpaid = dealFigures(deal).clientUnpaid;
    item.clientsUnpaid += unpaid;
    totals.clientsUnpaid += unpaid;
    byCenter.set(key, item);
  }
  const deposits = new Map();
  for (const deal of activeDeals) {
    if (deal.flow !== 'center' || !dealPaymentDate(deal) || (deal.source_book && deal.center_settled)) continue;
    const f = dealFigures(deal);
    const accrued = deal.deposit_accrual == null
      ? (deal.center === 'Демо-центр В' ? f.share : f.net)
      : money(deal.deposit_accrual);
    deposits.set(deal.center, money((deposits.get(deal.center) || 0) + accrued));
  }
  for (const movement of movements) {
    if (movement.affects_balance === 0) continue;
    const key = movement.center || 'Без УЦ';
    deposits.set(key, money((deposits.get(key) || 0) + money(movement.amount)));
  }
  const settlements = [...new Set([...byCenter.keys(), ...deposits.keys()])]
    .map(center => {
      const item = byCenter.get(center) || { center, due: 0, owes: 0, clientsUnpaid: 0 };
      const deposit = deposits.get(center) || 0;
      return { ...item, due:money(item.due), owes:money(item.owes),
        clientsUnpaid:money(item.clientsUnpaid), deposit, payFromCard:money(item.due) };
    }).sort((a, b) => a.center.localeCompare(b.center, 'ru'));
  const mineAgentDue = selected.filter(deal => deal.flow === 'mine')
    .reduce((sum, deal) => sum + dealFigures(deal).agentDue, 0);
  totals.payFromCard = settlements.reduce((sum, item) => sum + item.payFromCard, 0) + mineAgentDue;
  for (const key of Object.keys(totals)) totals[key] = money(totals[key]);
  return { totals, settlements };
}

export function documentReminder(document, today) {
  if (!document.expires_on || document.annulled_at) return null;
  const remindOn = shiftMonths(document.expires_on, -6);
  return {
    ...document,
    remind_on: remindOn,
    visible: !document.reminder_done && today >= remindOn,
    overdue: !document.reminder_done && today > document.expires_on,
  };
}
