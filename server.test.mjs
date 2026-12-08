import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.dirname(fileURLToPath(import.meta.url));

test('локальная CRM сохраняет записи без импорта старого Excel', async () => {
  const testRoot = path.join(root, '.tmp-tests');
  fs.mkdirSync(testRoot, { recursive:true });
  const scratch = fs.mkdtempSync(path.join(testRoot, 'crm-smoke-'));
  const child = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    cwd: root, env: { ...process.env, CRM_DATA_DIR:scratch, CRM_PORT:'0' },
    windowsHide: true, stdio:['ignore','pipe','pipe'],
  });
  let serverUrl = '';
  try {
    serverUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Сервер не запустился за 10 секунд.')), 10000);
      child.stdout.on('data', data => {
        const match = String(data).match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      });
      child.on('exit', code => { clearTimeout(timer); reject(new Error(`Сервер завершился: ${code}`)); });
    });
    const call = async (route, method = 'GET', body) => {
      const response = await fetch(serverUrl + route, { method,
        headers: body ? { Origin:serverUrl, 'Content-Type':'application/json' } : method === 'GET' ? {} : { Origin:serverUrl },
        body: body ? JSON.stringify(body) : undefined });
      return { status:response.status, data:await response.json() };
    };
    const first = await call('/api/state');
    const logo = await fetch(serverUrl + '/assets/center-b.svg');
    assert.equal(logo.status, 200);
    assert.match(logo.headers.get('content-type'), /image\/svg\+xml/);
    assert.equal(first.data.clients.length, 0);
    assert.equal(first.data.deals.length, 0);
    const client = await call('/api/clients', 'POST', { full_name:'Тестовый клиент',
      cloud_url:'https://cloud.mail.ru/home/Тестовый клиент', email:'test@example.org' });
    assert.equal(client.status, 200);
    const doc = await call('/api/documents', 'POST', { client_id:client.data.id,
      title:'Тестовый документ', expires_on:'2027-08-31' });
    assert.equal(doc.status, 200);
    const task = await call('/api/tasks', 'POST', { client_id:client.data.id,
      title:'Напомнить о себе', due_on:'2026-12-01' });
    assert.equal(task.status, 200);
    const movement = await call('/api/movements', 'POST', { moved_on:'2026-11-24',
      center:'Демо-центр В', operation:'Остаток с прошлого месяца', amount:18000 });
    assert.equal(movement.status, 200);
    const deal = await call('/api/deals', 'POST', { client_id:client.data.id,
      paid_date:'2026-11-24',center:'Демо-центр В',flow:'mine',model:'fixed',
      client_amount:6000,to_center:1200 });
    assert.equal(deal.status, 200);
    const centerDeal = await call('/api/deals', 'POST', { client_id:client.data.id,
      paid_date:'2026-11-24',center:'Демо-центр Б',flow:'center',model:'percent',percent:35,
      client_amount:10588,payout_method:'По ГПХ (с НДФЛ)',client_paid_center:true });
    assert.equal(centerDeal.status, 200);
    const quickStage = await call(`/api/deals/${centerDeal.data.id}/progress`, 'PATCH',
      { field:'frdo_status', value:'Да' });
    assert.equal(quickStage.status, 200);
    const detailStage = await call(`/api/deals/${centerDeal.data.id}/progress`, 'PATCH',
      { flags:{ doc_sent:true }, doc_issued_date:'2026-11-20', notes:'Дата внесена вручную' });
    assert.equal(detailStage.status, 200);
    const newClientDeal = await call('/api/deals', 'POST', { client_name:'Новый клиент',
      paid_date:'2026-11-24',center:'Демо-партнёр А',flow:'center',model:'fixed',
      client_amount:5000,to_center:1000,client_paid_center:true });
    assert.equal(newClientDeal.status, 200);
    const state = await call('/api/state');
    assert.deepEqual([state.data.clients.length,state.data.deals.length,state.data.documents.length,state.data.movements.length,state.data.tasks.length],[2,3,1,1,1]);
    const newClientId = state.data.deals.find(x => x.id === newClientDeal.data.id).client_id;
    const linkedDoc = await call('/api/documents', 'POST', { client_id:newClientId,
      deal_id:newClientDeal.data.id, title:'Документ по сделке', expires_on:'2027-12-01' });
    const linkedTask = await call('/api/tasks', 'POST', { client_id:newClientId,
      deal_id:newClientDeal.data.id, title:'Проверить документ', due_on:'2026-12-01' });
    assert.deepEqual([linkedDoc.status,linkedTask.status], [200,200]);
    assert.equal((await call(`/api/deals/${newClientDeal.data.id}`, 'DELETE')).status, 200);
    const afterDelete = (await call('/api/state')).data;
    assert.ok(!afterDelete.deals.some(x => x.id === newClientDeal.data.id));
    assert.equal(afterDelete.documents.find(x => x.id === linkedDoc.data.id).deal_id, null);
    assert.equal(afterDelete.tasks.find(x => x.id === linkedTask.data.id).deal_id, null);
    assert.equal(state.data.deals.find(x => x.id === centerDeal.data.id).tax, 555.9);
    assert.equal(state.data.deals.find(x => x.id === centerDeal.data.id).frdo_checked, 1);
    assert.equal(state.data.deals.find(x => x.id === centerDeal.data.id).frdo_status, 'Да');
    assert.equal(state.data.deals.find(x => x.id === centerDeal.data.id).doc_issued_date, '2026-11-20');
    assert.equal((await call(`/api/deals/${centerDeal.data.id}/progress`, 'PATCH',
      { field:'frdo_status', value:'Не требуется' })).status, 200);
    const frdoState = (await call('/api/state')).data.deals.find(x => x.id === centerDeal.data.id);
    assert.deepEqual([frdoState.frdo_status, frdoState.frdo_checked], ['Не требуется', 0]);
    assert.equal((await call(`/api/deals/${centerDeal.data.id}/progress`, 'PATCH',
      { field:'agent_paid', value:true })).status, 200);
    const agentState = (await call('/api/state')).data.deals.find(x => x.id === centerDeal.data.id);
    assert.deepEqual([agentState.agent_paid, agentState.client_amount, agentState.tax], [1, 10588, 555.9]);
    const archiveDb = new DatabaseSync(path.join(scratch, 'crm.sqlite'));
    archiveDb.prepare('UPDATE deals SET source_book=?, source_net=? WHERE id=?').run('Тестовый Excel', 1234.56, centerDeal.data.id);
    archiveDb.close();
    assert.equal((await call(`/api/deals/${centerDeal.data.id}`, 'PUT', {
      client_id:client.data.id, paid_date:'2026-11-24', center:'Демо-центр Б', flow:'center', model:'percent',
      percent:35, client_amount:10588 })).status, 400);
    assert.equal((await call(`/api/deals/${centerDeal.data.id}/progress`, 'PATCH',
      { field:'doc_received', value:true })).status, 200);
    const archivedUpdated = (await call('/api/state')).data.deals.find(x => x.id === centerDeal.data.id);
    assert.deepEqual([archivedUpdated.doc_received, archivedUpdated.source_net, archivedUpdated.progress_dirty],
      [1, 1234.56, 1]);
    const closeMonth = await call('/api/movements/close', 'PATCH',
      { month:'2026-11', center:'Демо-центр В', closed:true });
    assert.equal(closeMonth.data.updated, 1);
    assert.equal((await call('/api/state')).data.movements[0].closed, 1);
    assert.equal((await call('/api/state')).data.movements[0].affects_balance, 1);
    const rejectedDeal = await call('/api/deals', 'POST', { client_name:'Несозданный клиент',
      paid_date:'2026-11-24',flow:'mine',model:'fixed',client_amount:1000 });
    assert.equal(rejectedDeal.status, 400);
    assert.equal((await call('/api/state')).data.clients.length, 2);
    const balances = await call('/api/settings/balances', 'PUT', {
      month:'2026-11', card_balance:109595, unstarted_clients_money:'' });
    assert.equal(balances.status, 200);
    assert.equal((await call('/api/state')).data.settings.card_balance, '109595');
    const invalid = await call('/api/clients', 'POST', { full_name:'Тест', cloud_url:'https://example.org/public' });
    assert.equal(invalid.status, 400);
    const snapshot = await call('/api/backup', 'POST');
    assert.equal(snapshot.status, 200);
    assert.ok(fs.existsSync(snapshot.data.path));
    const octoberInvoice = await call('/api/deals', 'POST', { client_id:client.data.id,
      paid_date:'2026-10-31', payment_received_on:'', center:'Демо-центр В',
      flow:'mine', model:'fixed', client_amount:6000, to_center:1200 });
    assert.equal(octoberInvoice.status, 200);
    assert.equal((await call('/api/state')).data.deals.find(x => x.id === octoberInvoice.data.id).payment_received_on, '');
    assert.equal((await call(`/api/deals/${octoberInvoice.data.id}/progress`, 'PATCH',
      { flags:{}, payment_received_on:'2026-11-25' })).status, 200);
    assert.equal((await call('/api/state')).data.deals.find(x => x.id === octoberInvoice.data.id).payment_received_on, '2026-11-25');
    const centerInvoice = await call('/api/deals', 'POST', { client_id:client.data.id,
      paid_date:'2026-10-31', payment_received_on:'', center:'Демо-центр Б',
      flow:'center', model:'percent', percent:35, client_amount:10000 });
    assert.equal(centerInvoice.status, 200);
    assert.equal((await call(`/api/deals/${centerInvoice.data.id}/progress`, 'PATCH',
      { flags:{ client_paid_center:true } })).status, 400);
    assert.equal((await call(`/api/deals/${centerInvoice.data.id}/progress`, 'PATCH',
      { flags:{ client_paid_center:true }, payment_received_on:'2026-11-25' })).status, 200);
  } finally {
    child.kill();
    if (child.exitCode === null) await once(child, 'exit');
    const base = path.resolve(testRoot);
    const actual = path.resolve(scratch);
    const relative = path.relative(base, actual);
    if (relative.startsWith('crm-smoke-') && !relative.includes(path.sep)) {
      fs.rmSync(actual, { recursive:true, force:true, maxRetries:5, retryDelay:200 });
    }
  }
});
