import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, shiftMonths, documentReminder, dealFigures, dealFollowUpReasons, dealPaymentDate, dealListBuckets } from './finance.mjs';

test('закрытую сделку прошлого месяца можно найти фильтром по всей истории', () => {
  const deal = { id:117, flow:'center', paid_date:'2026-10-13',
    payment_received_on:'2026-10-13', client_paid_center:1, center_settled:1,
    doc_received:1, frdo_status:'Да', agent_fee:0 };
  const month = dealListBuckets([deal], 'center', '2026-11', 'all');
  assert.deepEqual([month.listed.length,month.carried.length], [0,0]);
  const closed = dealListBuckets([deal], 'center', '2026-11', 'closed');
  assert.deepEqual([closed.global,closed.listed.map(x => x.id)], [true,[117]]);
  const search = dealListBuckets([deal], 'center', '2026-11', 'all', true);
  assert.deepEqual(search.listed.map(x => x.id), [117]);
});

test('октябрьский счёт, оплаченный в ноябре, попадает только в ноябрьские деньги', () => {
  const mine = { paid_date:'2026-10-20', payment_received_on:'2026-11-25',
    center:'Демо-центр В', flow:'mine', model:'fixed', client_amount:6000,
    to_center:1200, center_paid:1, agent_fee:0, agent_paid:1 };
  const center = { paid_date:'2026-10-22', payment_received_on:'2026-11-25',
    center:'Демо-партнёр А', flow:'center', model:'fixed', client_amount:17000,
    to_center:1500, client_paid_center:1, center_settled:0, agent_fee:3500, agent_paid:1 };
  assert.equal(dealPaymentDate(mine), '2026-11-25');
  assert.deepEqual([summarize([mine,center], [], '2026-10').totals.count,
    summarize([mine,center], [], '2026-10').totals.clientAmount], [0,0]);
  assert.deepEqual([summarize([mine,center], [], '2026-11').totals.count,
    summarize([mine,center], [], '2026-11').totals.clientAmount], [2,23000]);
  const unpaid = { ...mine, payment_received_on:'' };
  assert.equal(dealFollowUpReasons(unpaid)[0], 'Клиент не оплатил');
  assert.equal(summarize([unpaid], [], '2026-10').totals.clientAmount, 0);
});

test('старые незавершённые сделки видны для работы без повторного начисления', () => {
  const paidButNoFrdo = { paid_date:'2026-10-15', flow:'mine', client_amount:6000,
    to_center:1200, center_paid:1, doc_received:1, frdo_status:'Нет' };
  const clientUnpaid = { paid_date:'2026-10-20', flow:'center', client_amount:17000,
    client_paid_center:0, doc_received:1, frdo_status:'Да' };
  const deposit = { paid_date:'2026-10-23', flow:'center', client_amount:42000,
    client_paid_center:1, center_settled:0, payout_method:'Оставить депозитом',
    doc_received:1, frdo_status:'Не требуется' };
  assert.deepEqual(dealFollowUpReasons(paidButNoFrdo), ['Нет в ФРДО']);
  assert.deepEqual(dealFollowUpReasons(clientUnpaid), ['Клиент не оплатил']);
  assert.deepEqual(dealFollowUpReasons(deposit), []);
  const november = summarize([paidButNoFrdo,clientUnpaid,deposit], [], '2026-11');
  assert.deepEqual([november.totals.count,november.totals.clientAmount,november.totals.mineNet], [0,0,0]);
});

test('аннулированная сделка не входит в суммы и не создаёт напоминание', () => {
  const active = { paid_date:'2026-11-25', center:'Демо-партнёр А', flow:'center',
    model:'fixed', client_amount:17000, to_center:1500, client_paid_center:1,
    agent_fee:3500, agent_paid:0 };
  const cancelled = { ...active, cancelled_at:'2026-11-25T10:00:00Z' };
  assert.equal(summarize([active], [], '2026-11').totals.clientAmount, 17000);
  const result = summarize([cancelled], [], '2026-11');
  assert.deepEqual([result.totals.count,result.totals.clientAmount,result.totals.toAgents], [0,0,0]);
  assert.equal(documentReminder({ expires_on:'2027-05-25', annulled_at:'2026-11-25T10:00:00Z' }, '2026-11-25'), null);
});

test('октябрьский депозит переходит в ноябрь и уменьшается на зачёты', () => {
  const movements = [{ center:'Демо-центр В', amount:18000 }, ...Array.from({length:6}, () => ({center:'Демо-центр В', amount:-1200}))];
  const deal = { paid_date:'2026-11-09', center:'Демо-центр В', flow:'mine', model:'fixed',
    client_amount:6000, to_center:1200, center_paid:1, agent_fee:0, agent_paid:1 };
  const result = summarize([deal], movements, '2026-11');
  assert.equal(result.settlements[0].deposit, 10800);
  assert.equal(result.settlements[0].payFromCard, 0);
  assert.equal(result.totals.toCenter, 0);
});

test('лист выплат выбранного месяца не включает долг за прошлый месяц', () => {
  const october = { paid_date:'2026-10-30', center:'Демо-центр Б', flow:'center', model:'fixed',
    client_amount:10000, to_center:3000, client_paid_center:1, center_settled:0 };
  const november = summarize([october], [], '2026-11');
  assert.equal(november.totals.centersOwe, 0);
  assert.equal(november.totals.count, 0);
});

test('депозит не уменьшает долг перед УЦ без записанного зачёта', () => {
  const deal = { paid_date:'2026-11-20', center:'Демо-центр В', flow:'mine', model:'fixed',
    client_amount:6000, to_center:1200, center_paid:0, agent_fee:0, agent_paid:1 };
  const result = summarize([deal], [{center:'Демо-центр В',amount:800}], '2026-11');
  assert.equal(result.totals.toCenter, 1200);
  assert.equal(result.totals.payFromCard, 1200);
});

test('начисление в УЦ и движение денег вместе формируют остаток депозита', () => {
  const deal = { paid_date:'2026-10-10', center:'Демо-центр В', flow:'center', model:'fixed',
    client_amount:50000, to_center:8000, source_share:42000, source_net:37000,
    deposit_accrual:42000, client_paid_center:1, center_settled:0 };
  const movements = [{center:'Демо-центр В',amount:-24000},{center:'Демо-центр В',amount:-7200}];
  const result = summarize([deal], movements, '2026-11');
  assert.equal(result.settlements[0].deposit, 10800);
  assert.equal(result.totals.centersOwe, 0);
});

test('для новой сделки выплата УЦ уменьшает остаток один раз через движение', () => {
  const deal = { paid_date:'2026-11-24', center:'Демо-центр Б', flow:'center', model:'percent',
    client_amount:10000, percent:35, payout_method:'По ГПХ (с НДФЛ)',
    client_paid_center:1, center_settled:1 };
  const movement = { center:'Демо-центр Б', amount:-2975 };
  const result = summarize([deal], [movement], '2026-11');
  assert.equal(result.settlements[0].deposit, 0);
  assert.equal(result.totals.centersOwe, 0);
});

test('дата напоминания за шесть месяцев учитывает короткий февраль', () => {
  assert.equal(shiftMonths('2027-08-31', -6), '2027-02-28');
  const document = { expires_on:'2027-08-31', reminder_done:0 };
  assert.equal(documentReminder(document, '2027-02-27').visible, false);
  assert.equal(documentReminder(document, '2027-02-28').visible, true);
  assert.equal(documentReminder({...document,reminder_done:1}, '2027-03-01').visible, false);
});

test('доля и чистая сумма считают разные денежные потоки', () => {
  const mine = dealFigures({flow:'mine',model:'fixed',client_amount:6000,to_center:1200,
    agent_fee:600,expenses:100,center_paid:0,agent_paid:0});
  assert.deepEqual([mine.share,mine.net,mine.centerDue,mine.agentDue], [4800,4100,1200,600]);
  const center = dealFigures({flow:'center',model:'percent',client_amount:10000,percent:35,
    commission:210,tax:0,agent_fee:300,client_paid_center:1,center_settled:0});
  assert.deepEqual([center.share,center.net,center.centerOwes], [3500,2990,2990]);
});

test('ставки и округление новой сделки совпадают с Excel от 09.11', () => {
  const base = { flow:'center', model:'percent', percent:35, client_amount:10588,
    agent_fee:500, client_paid_center:1, center_settled:0 };
  const card = dealFigures({ ...base, payout_method:'Вывод на карту' });
  assert.deepEqual([card.share, card.net], [3706, 2983.64]);
  const gph = dealFigures({ ...base, payout_method:'По ГПХ (с НДФЛ)' });
  assert.deepEqual([gph.share, gph.net], [3706, 2650.10]);
});

test('агентские по сделке с УЦ не входят в списание с карты', () => {
  const center = { paid_date:'2026-11-24', center:'Демо-партнёр А', flow:'center',
    model:'fixed',client_amount:10000,to_center:2000,agent_fee:7000,agent_paid:0,
    client_paid_center:1 };
  const mine = { paid_date:'2026-11-24', center:'Демо-центр В', flow:'mine',
    model:'fixed',client_amount:6000,to_center:1200,center_paid:1,
    agent_fee:600,agent_paid:0 };
  const result = summarize([center,mine], [], '2026-11');
  assert.equal(result.totals.toAgents, 7600);
  assert.equal(result.totals.payFromCard, 600);
});
