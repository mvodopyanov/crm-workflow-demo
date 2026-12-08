import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync, backup } from 'node:sqlite';
import { execFile } from 'node:child_process';

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.CRM_DATA_DIR ? path.resolve(process.env.CRM_DATA_DIR) : path.join(root, 'data');
const backupDir = process.env.CRM_DATA_DIR ? path.join(dataDir, 'backups') : path.join(root, 'backups');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(backupDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, 'crm.sqlite'));
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
db.exec(`
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY, full_name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '', mailing_address TEXT NOT NULL DEFAULT '',
  cloud_url TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  photo BLOB, photo_mime TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS deals (
  id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL REFERENCES clients(id),
  paid_date TEXT NOT NULL, payment_received_on TEXT NOT NULL DEFAULT '',
  center TEXT NOT NULL, counterparty TEXT NOT NULL DEFAULT '',
  flow TEXT NOT NULL CHECK(flow IN ('mine','center')),
  client_type TEXT NOT NULL DEFAULT '', direction TEXT NOT NULL DEFAULT '',
  agent TEXT NOT NULL DEFAULT '', model TEXT NOT NULL CHECK(model IN ('fixed','percent')),
  percent REAL NOT NULL DEFAULT 0, client_amount REAL NOT NULL DEFAULT 0,
  to_center REAL NOT NULL DEFAULT 0, agent_fee REAL NOT NULL DEFAULT 0,
  expenses REAL NOT NULL DEFAULT 0, expenses_note TEXT NOT NULL DEFAULT '',
  payout_method TEXT NOT NULL DEFAULT '', commission REAL NOT NULL DEFAULT 0,
  tax REAL NOT NULL DEFAULT 0, center_paid INTEGER NOT NULL DEFAULT 0,
  agent_paid INTEGER NOT NULL DEFAULT 0, center_settled INTEGER NOT NULL DEFAULT 0,
  client_paid_center INTEGER NOT NULL DEFAULT 0,
  sent_to_work INTEGER NOT NULL DEFAULT 0, portal_access INTEGER NOT NULL DEFAULT 0,
  scan_received INTEGER NOT NULL DEFAULT 0, frdo_checked INTEGER NOT NULL DEFAULT 0,
  frdo_status TEXT NOT NULL DEFAULT '',
  doc_sent INTEGER NOT NULL DEFAULT 0, doc_sent_date TEXT NOT NULL DEFAULT '',
  tracking_number TEXT NOT NULL DEFAULT '', doc_received INTEGER NOT NULL DEFAULT 0,
  doc_received_date TEXT NOT NULL DEFAULT '', doc_issued_date TEXT NOT NULL DEFAULT '',
  progress_dirty INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '',
  cancelled_at TEXT, cancel_reason TEXT NOT NULL DEFAULT '',
  source_book TEXT, source_sheet TEXT, source_row INTEGER, source_stage TEXT,
  source_share REAL, source_net REAL, source_card_spend REAL, deposit_accrual REAL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL REFERENCES clients(id),
  deal_id INTEGER REFERENCES deals(id), title TEXT NOT NULL, expires_on TEXT NOT NULL,
  reminder_done INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '',
  annulled_at TEXT, annulled_by_deal INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS movements (
  id INTEGER PRIMARY KEY, moved_on TEXT NOT NULL, center TEXT NOT NULL,
  operation TEXT NOT NULL, amount REAL NOT NULL, deal_id INTEGER REFERENCES deals(id),
  notes TEXT NOT NULL DEFAULT '', closed INTEGER NOT NULL DEFAULT 0,
  closure_dirty INTEGER NOT NULL DEFAULT 0, confirmed_at TEXT,
  affects_balance INTEGER NOT NULL DEFAULT 1, source_book TEXT, source_row INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES clients(id),
  deal_id INTEGER REFERENCES deals(id), title TEXT NOT NULL, due_on TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '',
  cancelled_by_deal INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS imports (
  id INTEGER PRIMARY KEY, source_book TEXT NOT NULL UNIQUE, source_path TEXT NOT NULL,
  source_sha256 TEXT NOT NULL, imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deal_count INTEGER NOT NULL, movement_count INTEGER NOT NULL
);
`);
function ensureColumns(table, columns) {
  const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(x => x.name));
  for (const [name, definition] of Object.entries(columns)) {
    if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }
}
ensureColumns('deals', { source_book:'TEXT', source_sheet:'TEXT', source_row:'INTEGER',
  source_stage:'TEXT', source_share:'REAL', source_net:'REAL', source_card_spend:'REAL',
  deposit_accrual:'REAL', doc_issued_date:"TEXT NOT NULL DEFAULT ''",
  progress_dirty:'INTEGER NOT NULL DEFAULT 0', frdo_status:"TEXT NOT NULL DEFAULT ''",
  cancelled_at:'TEXT', cancel_reason:"TEXT NOT NULL DEFAULT ''",
  payment_received_on:"TEXT NOT NULL DEFAULT ''" });
if (!db.prepare('SELECT 1 FROM settings WHERE key=?').get('payment_date_migrated_1')) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`UPDATE deals SET payment_received_on=paid_date
      WHERE flow='mine' OR client_paid_center=1`);
    db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('payment_date_migrated_1', '1');
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
ensureColumns('documents', { annulled_at:'TEXT', annulled_by_deal:'INTEGER NOT NULL DEFAULT 0' });
ensureColumns('tasks', { cancelled_by_deal:'INTEGER NOT NULL DEFAULT 0' });
ensureColumns('movements', { closed:'INTEGER NOT NULL DEFAULT 0',
  affects_balance:'INTEGER NOT NULL DEFAULT 1', source_book:'TEXT', source_row:'INTEGER',
  closure_dirty:'INTEGER NOT NULL DEFAULT 0', confirmed_at:'TEXT' });

if (!db.prepare("SELECT 1 FROM settings WHERE key='customer_profiles_v1'").get()) {
  await makeBackup(true);
  db.exec('BEGIN IMMEDIATE');
  try {
    ensureColumns('clients', { kind:"TEXT NOT NULL DEFAULT ''", contacts:"TEXT NOT NULL DEFAULT '[]'" });
    ensureColumns('deals', { training_contact:"TEXT NOT NULL DEFAULT ''", learners:"TEXT NOT NULL DEFAULT '[]'" });
    ensureColumns('documents', { recipient:"TEXT NOT NULL DEFAULT ''" });
    db.exec(`UPDATE clients SET kind=COALESCE((SELECT CASE WHEN COUNT(DISTINCT NULLIF(client_type,''))=1
      THEN CASE MAX(client_type) WHEN 'Физлицо' THEN 'person' WHEN 'Юрлицо' THEN 'org' END END
      FROM deals WHERE deals.client_id=clients.id),'');
      INSERT INTO settings(key,value) VALUES('customer_profiles_v1','1'); COMMIT`);
  } catch(error) {db.exec('ROLLBACK');throw error}
}
function rosterFor(dealId) {
  return db.prepare('SELECT p.id,p.name,p.client_id FROM enrollment e JOIN participants p ON p.id=e.person_id WHERE e.deal_id=? ORDER BY e.rowid').all(dealId);
}
function addParticipant(clientId, name, key = crypto.randomUUID()) {
  if (!name || !/^[a-f0-9-]{36}$/i.test(key)) throw Error('Проверьте ФИО слушателя.');
  const old=db.prepare('SELECT client_id,name FROM participants WHERE id=?').get(key);
  if (old && (old.client_id!==Number(clientId) || old.name!==name)) throw Error('Слушатель относится к другой записи.');
  if (!old) db.prepare('INSERT INTO participants(id,client_id,name) VALUES(?,?,?)').run(key,clientId,name);
  return key;
}
function enroll(dealId,key) {
  db.prepare('INSERT OR IGNORE INTO enrollment(deal_id,person_id) VALUES(?,?)').run(dealId,key);
}
function mirrorNames(dealId) {
  db.prepare('UPDATE deals SET learners=? WHERE id=?').run(JSON.stringify(rosterFor(dealId).map(p=>p.name)),dealId);
}
function saveRoster(dealId,body) {
  const old=rosterFor(dealId);
  const {client_id}=db.prepare('SELECT client_id FROM deals WHERE id=?').get(dealId);
  const roster=body.roster ?? body.learners.map(name=>old.find(p=>p.name===name) || {name});
  const keys=roster.map(p=>addParticipant(client_id,text(p.name),p.id || undefined));
  if (new Set(keys).size!==keys.length) throw Error('Этот слушатель уже выбран в группе.');
  for (const p of old) {
    if (!keys.includes(p.id) && db.prepare('SELECT 1 FROM documents WHERE deal_id=? AND recipient_id=?').get(dealId,p.id))
      throw Error('У слушателя есть документ в этой сделке. Сначала исправьте привязку документа.');
  }
  db.prepare('DELETE FROM enrollment WHERE deal_id=?').run(dealId);
  for (const key of keys) enroll(dealId,key);
  mirrorNames(dealId);
}
function saveRecipient(id,body) {
  const {client_id,deal_id}=db.prepare('SELECT client_id,deal_id FROM documents WHERE id=?').get(id);
  const org=db.prepare('SELECT kind FROM clients WHERE id=?').get(client_id)?.kind==='org';
  let key=body.recipient_id || null, name=text(body.recipient);
  if (key) {
    const p=db.prepare('SELECT name FROM participants WHERE id=? AND client_id=?').get(key,client_id);
    if (!p || (deal_id && !rosterFor(deal_id).some(r=>r.id===key))) throw Error('Выберите слушателя этой сделки.');
    name=p.name;
  } else if (org && name) {
    key=addParticipant(client_id,name);
    if (deal_id) {enroll(deal_id,key);mirrorNames(deal_id);}
  }
  db.prepare('UPDATE documents SET recipient=?,recipient_id=? WHERE id=?').run(name,key,id);
}
if (!db.prepare("SELECT 1 FROM settings WHERE key='org_roster_v2'").get()) {
  await makeBackup(true);
  atomic(()=>{
    ensureColumns('clients',{org_profile:"TEXT NOT NULL DEFAULT '{}'"});
    db.exec(`CREATE TABLE participants(id TEXT PRIMARY KEY, client_id INTEGER NOT NULL REFERENCES clients(id), name TEXT NOT NULL);
      CREATE TABLE enrollment(deal_id INTEGER NOT NULL REFERENCES deals(id) ON DELETE CASCADE,person_id TEXT NOT NULL REFERENCES participants(id),PRIMARY KEY(deal_id,person_id));`);
    ensureColumns('documents',{recipient_id:'TEXT REFERENCES participants(id)'});
    for(const d of db.prepare("SELECT id,client_id,learners FROM deals WHERE learners!='[]'").all())
      for(const name of JSON.parse(d.learners)) enroll(d.id,addParticipant(d.client_id,name));
    for(const doc of db.prepare("SELECT d.* FROM documents d JOIN clients c ON c.id=d.client_id WHERE c.kind='org' AND d.recipient!=''").all()){
      const matches=doc.deal_id?rosterFor(doc.deal_id).filter(p=>p.name===doc.recipient && p.client_id===doc.client_id):[];
      if(matches.length===1) db.prepare('UPDATE documents SET recipient_id=? WHERE id=?').run(matches[0].id,doc.id);
    }
    db.exec("INSERT INTO settings(key,value) VALUES('org_roster_v2','1')");
  });
}

const PORT = Number(process.env.CRM_PORT ?? 4188);
const HOST = '127.0.0.1';
function openBrowser() {
  if (process.env.CRM_OPEN_BROWSER !== '1' || process.platform !== 'win32') return;
  execFile('rundll32.exe', ['url.dll,FileProtocolHandler', `http://${HOST}:${PORT}`],
    { windowsHide:true }, error => { if (error) console.error('Не удалось открыть браузер:', error.message); });
}
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
const text = value => String(value ?? '').trim();
const date = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return '';
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.toISOString().slice(0, 10) === value ? value : '';
};
const nonnegative = value => {
  const number = Number(value || 0);
  if (!Number.isFinite(number) || number < 0 || Math.abs(Math.round(number * 100) / 100 - number) > 0.000001)
    throw new Error('Сумма должна быть неотрицательной, с точностью до копеек.');
  return Math.round(number * 100) / 100;
};
const boolean = value => value ? 1 : 0;
const isDriveFolder = raw => /^[a-z]:\\/i.test(raw) && !/[<>:"|?*\x00-\x1f]/.test(raw.slice(2));
const allowedUrl = value => {
  const raw = text(value).replace(/^"(.*)"$/, '$1');
  if (!raw || isDriveFolder(raw)) return raw;
  const parsed = URL.parse(raw);
  if (parsed?.protocol !== 'https:' || !/(^|\.)cloud\.mail\.ru$/i.test(parsed.hostname)) {
    throw new Error('Вставьте полный путь из Проводника или ссылку https://cloud.mail.ru/…');
  }
  return parsed.toString();
};

const definitions = {
  clients: {
    fields: ['full_name', 'phone', 'email', 'mailing_address', 'cloud_url', 'notes'],
    parse: x => ({
      full_name: text(x.full_name), phone: text(x.phone), email: text(x.email),
      mailing_address: text(x.mailing_address), cloud_url: allowedUrl(x.cloud_url),
      notes: text(x.notes),
    }),
    required: x => { if (!x.full_name) throw new Error('Укажите имя клиента.'); },
  },
  deals: {
    fields: ['client_id','paid_date','payment_received_on','center','counterparty','flow','client_type','direction','agent',
      'model','percent','client_amount','to_center','agent_fee','expenses','expenses_note',
      'payout_method','commission','tax','center_paid','agent_paid','center_settled',
      'client_paid_center','sent_to_work','portal_access','scan_received','frdo_checked','frdo_status',
      'doc_sent','doc_sent_date','tracking_number','doc_received','doc_received_date',
      'doc_issued_date','notes'],
    parse: x => ({
      client_id: Number(x.client_id), paid_date: date(x.paid_date),
      payment_received_on: x.payment_received_on === undefined
        ? (x.flow === 'center' && !x.client_paid_center ? '' : date(x.paid_date))
        : date(x.payment_received_on), center: text(x.center),
      counterparty: text(x.counterparty), flow: x.flow === 'center' ? 'center' : 'mine',
      client_type: text(x.client_type), direction: text(x.direction), agent: text(x.agent),
      model: x.model === 'percent' ? 'percent' : 'fixed', percent: Number(x.percent || 0),
      client_amount: nonnegative(x.client_amount), to_center: nonnegative(x.to_center),
      agent_fee: nonnegative(x.agent_fee), expenses: nonnegative(x.expenses),
      expenses_note: text(x.expenses_note), payout_method: text(x.payout_method),
      commission: nonnegative(x.commission), tax: nonnegative(x.tax),
      center_paid: boolean(x.center_paid), agent_paid: boolean(x.agent_paid),
      center_settled: boolean(x.center_settled), client_paid_center: boolean(x.client_paid_center),
      sent_to_work: boolean(x.sent_to_work), portal_access: boolean(x.portal_access),
      scan_received: boolean(x.scan_received), frdo_checked: boolean(x.frdo_checked),
      frdo_status: ['Да','Нет','Не требуется'].includes(x.frdo_status)
        ? x.frdo_status : x.frdo_checked ? 'Да' : 'Нет',
      doc_sent: boolean(x.doc_sent), doc_sent_date: date(x.doc_sent_date),
      tracking_number: text(x.tracking_number), doc_received: boolean(x.doc_received),
      doc_received_date: date(x.doc_received_date),
      doc_issued_date: date(x.doc_issued_date), notes: text(x.notes),
    }),
    required: x => {
      if (!Number.isSafeInteger(x.client_id) || !db.prepare('SELECT 1 FROM clients WHERE id=?').get(x.client_id)) throw new Error('Выберите клиента.');
      if (!x.paid_date || !x.center) throw new Error('Укажите дату сделки и учебный центр.');
      if (x.flow === 'center' && Boolean(x.client_paid_center) !== Boolean(x.payment_received_on))
        throw new Error('Для оплаты клиента в УЦ укажите фактическую дату поступления денег.');
      if (!Number.isFinite(x.percent) || x.percent < 0 || x.percent > 100) throw new Error('Процент должен быть от 0 до 100.');
      if (x.model === 'percent' && x.percent === 0) throw new Error('Для модели «Процент» укажите мой процент.');
      x.frdo_checked = Number(x.frdo_status === 'Да');
      const share = x.model === 'percent'
        ? Math.round(x.client_amount * x.percent / 100) : x.client_amount - x.to_center;
      x.commission = x.flow === 'center' && x.payout_method === 'Вывод на карту'
        ? Math.round(share * 0.06 * 100) / 100 : 0;
      x.tax = x.flow === 'center' && x.payout_method === 'По ГПХ (с НДФЛ)'
        ? Math.round(share * 0.15 * 100) / 100 : 0;
    },
  },
  documents: {
    fields: ['client_id','deal_id','title','expires_on','reminder_done','notes'],
    parse: x => ({ client_id: Number(x.client_id), deal_id: x.deal_id ? Number(x.deal_id) : null,
      title: text(x.title), expires_on: date(x.expires_on), reminder_done: boolean(x.reminder_done),
      notes: text(x.notes) }),
    required: x => {
      if (!Number.isSafeInteger(x.client_id) || !db.prepare('SELECT 1 FROM clients WHERE id=?').get(x.client_id)) throw new Error('Выберите клиента.');
      if (!x.title || !x.expires_on) throw new Error('Укажите документ и дату окончания.');
      if (x.deal_id && !db.prepare('SELECT 1 FROM deals WHERE id=? AND client_id=? AND cancelled_at IS NULL').get(x.deal_id, x.client_id)) throw new Error('Сделка не относится к выбранному клиенту или аннулирована.');
    },
  },
  movements: {
    fields: ['moved_on','center','operation','amount','deal_id','notes'],
    parse: x => ({ moved_on: date(x.moved_on), center: text(x.center),
      operation: text(x.operation), amount: Number(x.amount),
      deal_id: x.deal_id ? Number(x.deal_id) : null, notes: text(x.notes) }),
    required: x => {
      if (!x.moved_on || !x.center || !x.operation) throw new Error('Заполните дату, учебный центр и вид операции.');
      if (!Number.isFinite(x.amount) || x.amount === 0 || Math.abs(Math.round(x.amount * 100) / 100 - x.amount) > 0.000001)
        throw new Error('Введите сумму со знаком, с точностью до копеек.');
      if (x.deal_id && !db.prepare('SELECT 1 FROM deals WHERE id=? AND cancelled_at IS NULL').get(x.deal_id)) throw new Error('Сделка не найдена или аннулирована.');
    },
  },
  tasks: {
    fields: ['client_id','deal_id','title','due_on','done','notes'],
    parse: x => ({ client_id: x.client_id ? Number(x.client_id) : null,
      deal_id: x.deal_id ? Number(x.deal_id) : null, title: text(x.title),
      due_on: date(x.due_on), done: boolean(x.done), notes: text(x.notes) }),
    required: x => {
      if (!x.title || !x.due_on) throw new Error('Укажите задачу и дату.');
      if (x.client_id && !db.prepare('SELECT 1 FROM clients WHERE id=?').get(x.client_id)) throw new Error('Клиент не найден.');
      if (x.deal_id && !db.prepare('SELECT 1 FROM deals WHERE id=? AND cancelled_at IS NULL').get(x.deal_id)) throw new Error('Сделка не найдена или аннулирована.');
    },
  },
};

function json(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(body);
}

function readBody(request, limit = 8_000_000) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', chunk => {
      body += chunk;
      if (body.length > limit) { reject(new Error('Слишком большой запрос.')); request.destroy(); }
    });
    request.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('Некорректные данные.')); }
    });
    request.on('error', reject);
  });
}

function localDate() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow', year: 'numeric',
    month: '2-digit', day: '2-digit' }).format(new Date());
}

async function makeBackup(force = false) {
  const target = path.join(backupDir, `crm-${localDate()}${force ? '-' + Date.now() : ''}.sqlite`);
  if (!force && fs.existsSync(target)) return target;
  await backup(db, target);
  return target;
}

function atomic(action) {
  db.exec('SAVEPOINT profile_write');
  try { const result=action(); db.exec('RELEASE profile_write'); return result; }
  catch(error) { db.exec('ROLLBACK TO profile_write; RELEASE profile_write'); throw error; }
}
function savePeople(table,id,body) {
  if(table==='clients' && body.kind !== undefined) {
    if(!['','org','person'].includes(body.kind)) throw Error('Выберите тип клиента.');
    db.prepare('UPDATE clients SET kind=? WHERE id=?').run(body.kind,id);
    if(body.org_profile!==undefined) db.prepare('UPDATE clients SET org_profile=? WHERE id=?').run(JSON.stringify(body.org_profile),id);
    if(body.contacts !== undefined) {
      const old=JSON.parse(db.prepare('SELECT contacts FROM clients WHERE id=?').get(id).contacts);
      const contacts=body.contacts.map(c=>({
        id:c.id || crypto.randomUUID(), name:text(c.name), role:text(c.role), phone:text(c.phone),
        emails:c.emails ?? old.find(o=>o.id===c.id)?.emails, phones:c.phones ?? old.find(o=>o.id===c.id)?.phones, email:text(c.email), notes:text(c.notes), primary:Boolean(c.primary)
      }));
      if(contacts.some((c,i)=>!c.name || (body.contacts[i].id && !old.some(o=>o.id===c.id))) ||
        new Set(contacts.map(c=>c.id)).size!==contacts.length || contacts.filter(c=>c.primary).length>1)
        throw Error('Проверьте имена контактов и основной контакт.');
      db.prepare('UPDATE clients SET contacts=? WHERE id=?').run(JSON.stringify(contacts),id);
    }
  }
  if(table==='deals' && (body.training_contact!==undefined || body.learners!==undefined || body.roster!==undefined)) {
    const d=db.prepare('SELECT d.training_contact,c.contacts,c.kind FROM deals d JOIN clients c ON c.id=d.client_id WHERE d.id=?').get(id);
    if(body.training_contact!==undefined){
      const chosen=text(body.training_contact);
      if(chosen && chosen!==d.training_contact && !(d.kind==='org' && JSON.parse(d.contacts).some(c=>c.id===chosen)))
        throw Error('Выберите контакт этой организации.');
      db.prepare('UPDATE deals SET training_contact=? WHERE id=?').run(chosen,id);
    }
    if(body.roster!==undefined || body.learners!==undefined) saveRoster(id,body);
  }
  if(table==='documents' && body.recipient!==undefined) saveRecipient(id,body);
}
function saveRecord(table, id, body) {
  if (table === 'deals' && !id && !body.client_id && text(body.client_name)) {
    const name = text(body.client_name);
    db.exec('SAVEPOINT create_customer');
    try {
      const matches = db.prepare('SELECT id,full_name FROM clients').all().filter(row =>
        row.full_name.toLocaleLowerCase('ru-RU') === name.toLocaleLowerCase('ru-RU'));
      if(matches.length) throw Error('Выберите клиента из найденного списка.');
      const clientId = Number(db.prepare('INSERT INTO clients(full_name,kind) VALUES(?,?)').run(name, body.new_kind === 'org' ? 'org' : 'person').lastInsertRowid);
      const result = saveRecord(table, id, { ...body, client_id:clientId, counterparty:body.counterparty || name });
      db.exec('RELEASE create_customer');
      return result;
    } catch (error) {
      db.exec('ROLLBACK TO create_customer; RELEASE create_customer');
      throw error;
    }
  }
  const def = definitions[table];
  const record = def.parse(body);
  def.required(record);
  if (id) {
    const existing = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
    if (!existing) throw new Error('Запись не найдена.');
    if (table === 'deals' && existing.cancelled_at)
      throw new Error('Сделка недоступна для изменения.');
    if (table === 'deals' && Number(body.client_id)!==existing.client_id &&
        db.prepare('SELECT 1 FROM documents WHERE deal_id=?').get(id))
      throw Error('У сделки есть документы. Сначала измените их привязку.');
    if ((table === 'deals' || table === 'movements') && existing.source_book)
      throw new Error('Это архивная строка из Excel. Её можно изменить после переноса актуального файла.');
    const assigns = def.fields.map(field => `${field}=?`).join(', ');
    db.prepare(`UPDATE ${table} SET ${assigns}, updated_at=CURRENT_TIMESTAMP WHERE id=?`)
      .run(...def.fields.map(field => record[field]), id);
    return id;
  }
  const columns = def.fields.join(', ');
  const marks = def.fields.map(() => '?').join(', ');
  if (table === 'deals') {
    const nextId = `SELECT MAX(COALESCE(MAX(id),0), COALESCE((SELECT CAST(value AS INTEGER)
      FROM settings WHERE key='highest_deleted_deal'),0))+1 FROM deals`;
    return Number(db.prepare(`INSERT INTO deals(id,${columns}) VALUES ((${nextId}),${marks})`)
      .run(...def.fields.map(field => record[field])).lastInsertRowid);
  }
  return Number(db.prepare(`INSERT INTO ${table} (${columns}) VALUES (${marks})`)
    .run(...def.fields.map(field => record[field])).lastInsertRowid);
}

const stageKeys = ['sent_to_work','portal_access','scan_received','doc_sent','doc_received','agent_paid'];
const progressKeys = [...stageKeys,'client_paid_center','center_paid','center_settled'];
function saveDealProgress(id, body) {
  const current = db.prepare('SELECT flow,client_paid_center,payment_received_on FROM deals WHERE id=? AND cancelled_at IS NULL').get(id);
  if (!current)
    throw new Error('Сделка не найдена или аннулирована.');
  const changes = {};
  if (body.field) {
    if (body.field === 'frdo_status') {
      if (!['Да','Нет','Не требуется'].includes(body.value)) throw new Error('Неверный статус ФРДО.');
      changes.frdo_status = body.value;
      changes.frdo_checked = Number(body.value === 'Да');
    } else {
      if (!stageKeys.includes(body.field) || typeof body.value !== 'boolean')
        throw new Error('Недопустимый статус сделки.');
      changes[body.field] = Number(body.value);
    }
  } else {
    if (!body.flags || typeof body.flags !== 'object') throw new Error('Не переданы статусы сделки.');
    for (const key of progressKeys) {
      if (key in body.flags) {
        if (typeof body.flags[key] !== 'boolean') throw new Error('Неверное значение статуса.');
        changes[key] = Number(body.flags[key]);
      }
    }
    if ('frdo_status' in body) {
      if (!['Да','Нет','Не требуется'].includes(body.frdo_status)) throw new Error('Неверный статус ФРДО.');
      changes.frdo_status = body.frdo_status;
      changes.frdo_checked = Number(body.frdo_status === 'Да');
    }
    for (const key of ['payment_received_on','doc_issued_date','doc_sent_date','doc_received_date']) {
      if (key in body) {
        if (body[key] && date(body[key]) !== body[key]) throw new Error('Неверная дата.');
        changes[key] = date(body[key]);
      }
    }
    for (const key of ['tracking_number','notes']) {
      if (key in body) changes[key] = text(body[key]);
    }
  }
  if (current.flow === 'center' &&
      Boolean(changes.client_paid_center ?? current.client_paid_center) !==
      Boolean(changes.payment_received_on ?? current.payment_received_on))
    throw new Error('Статус оплаты в УЦ и дата фактической оплаты должны совпадать.');
  if (!Object.keys(changes).length) throw new Error('Нет изменений этапов.');
  changes.source_stage = '';
  changes.progress_dirty = 1;
  const fields = Object.keys(changes);
  db.prepare(`UPDATE deals SET ${fields.map(key => `${key}=?`).join(', ')},
    updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(...fields.map(key => changes[key]), id);
}

function deleteDeal(id) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('SELECT 1 FROM deals WHERE id=? AND cancelled_at IS NULL').get(id))
      throw new Error('Сделка недоступна для удаления.');
    for (const table of ['documents','tasks','movements'])
      db.prepare(`UPDATE ${table} SET deal_id=NULL WHERE deal_id=?`).run(id);
    db.prepare('DELETE FROM deals WHERE id=?').run(id);
    db.prepare(`INSERT INTO settings(key,value) VALUES('highest_deleted_deal',?)
      ON CONFLICT(key) DO UPDATE SET value=MAX(CAST(value AS INTEGER),?)`).run(id,id);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function closeMovements(body) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(body.month || '') || typeof body.closed !== 'boolean')
    throw new Error('Укажите месяц и состояние расчёта.');
  const center = body.center === '*' ? '*' : text(body.center);
  if (!center) throw new Error('Укажите учебный центр.');
  const condition = center === '*' ? "substr(moved_on,1,7)=?" : "substr(moved_on,1,7)=? AND center=?";
  const parameters = center === '*' ? [body.month] : [body.month, center];
  const count = db.prepare(`SELECT COUNT(*) AS n FROM movements WHERE ${condition}`).get(...parameters).n;
  if (!count) throw new Error('За этот месяц движений не найдено.');
  db.prepare(`UPDATE movements SET closed=?, closure_dirty=1, confirmed_at=?,
    updated_at=CURRENT_TIMESTAMP WHERE ${condition}`).run(Number(body.closed),
    body.closed ? new Date().toISOString() : null, ...parameters);
  return count;
}

const server = http.createServer(async (request, response) => {
  try {
    const host = request.headers.host || '';
    if (!/^127\.0\.0\.1(?::\d+)?$/.test(host) && !/^localhost(?::\d+)?$/.test(host)) {
      return json(response, 403, { error: 'Доступ только с этого ноутбука.' });
    }
    const url = new URL(request.url, `http://${host}`);
    if (url.pathname.startsWith('/api/')) {
      if (request.method !== 'GET') {
        const origin = request.headers.origin;
        if (!origin || origin !== `http://${host}`) return json(response, 403, { error: 'Недопустимый источник запроса.' });
      }
      if (url.pathname === '/api/state' && request.method === 'GET') {
        const rows = table => db.prepare(`SELECT * FROM ${table} ORDER BY id DESC`).all();
        const clients = db.prepare(`SELECT id,full_name,kind,contacts,org_profile,phone,email,mailing_address,cloud_url,notes,
          CASE WHEN photo IS NULL THEN 0 ELSE 1 END AS has_photo FROM clients ORDER BY full_name COLLATE NOCASE`).all();
        return json(response, 200, { today: localDate(), clients, participants:rows('participants'), enrollment:db.prepare('SELECT * FROM enrollment ORDER BY rowid').all(), deals: db.prepare('SELECT * FROM deals WHERE cancelled_at IS NULL ORDER BY id DESC').all(),
          documents: rows('documents'), movements: rows('movements'), tasks: rows('tasks'),
          settings: Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(x => [x.key,x.value])),
          imports: db.prepare('SELECT source_book,source_sha256,deal_count,movement_count,imported_at FROM imports').all() });
      }
      if (url.pathname === '/api/settings/balances' && request.method === 'PUT') {
        const body = await readBody(request);
        if (!/^\d{4}-\d{2}$/.test(body.month || '')) throw new Error('Укажите месяц остатка на карте.');
        const card = body.card_balance === '' ? '' : String(nonnegative(body.card_balance));
        const unstarted = body.unstarted_clients_money === '' ? '' : String(nonnegative(body.unstarted_clients_money));
        await makeBackup();
        const write = db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)');
        db.exec('BEGIN IMMEDIATE');
        try {
          write.run('card_month', body.month);
          write.run('card_balance', card);
          write.run('unstarted_clients_money', unstarted);
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        return json(response, 200, { ok:true });
      }
      const folder = url.pathname.match(/^\/api\/clients\/(\d+)\/open-folder$/);
      if (folder && request.method === 'POST') {
        const client = db.prepare('SELECT cloud_url FROM clients WHERE id=?').get(Number(folder[1]));
        if (!client || !isDriveFolder(client.cloud_url)) throw Error('В карточке нет пути к папке на диске.');
        const info = await fs.promises.stat(client.cloud_url).catch(() => null);
        if (!info?.isDirectory()) throw Error('Папка недоступна. Проверьте путь и подключение диска в Проводнике.');
        await new Promise((resolve,reject) => {
          const child = execFile(path.join(process.env.SystemRoot, 'explorer.exe'), [client.cloud_url]);
          child.once('error', () => reject(Error('Не удалось открыть Проводник.')));
          child.once('spawn', resolve);
        });
        return json(response, 200, { ok:true });
      }
      const progress = url.pathname.match(/^\/api\/deals\/(\d+)\/progress$/);
      if (progress && request.method === 'PATCH') {
        const body = await readBody(request);
        await makeBackup();
        atomic(() => { if(!body.people_only) saveDealProgress(Number(progress[1]), body);
          else if (!db.prepare('SELECT 1 FROM deals WHERE id=? AND cancelled_at IS NULL').get(Number(progress[1]))) throw Error('Сделка недоступна.');
          savePeople('deals',Number(progress[1]),body); });
        return json(response, 200, { ok:true });
      }
      const deletion = url.pathname.match(/^\/api\/deals\/(\d+)$/);
      if (deletion && request.method === 'DELETE') {
        await makeBackup();
        deleteDeal(Number(deletion[1]));
        return json(response, 200, { ok:true });
      }
      if (url.pathname === '/api/movements/close' && request.method === 'PATCH') {
        const body = await readBody(request);
        await makeBackup();
        return json(response, 200, { updated:closeMovements(body) });
      }
      const photo = url.pathname.match(/^\/api\/clients\/(\d+)\/photo$/);
      if (photo && request.method === 'GET') {
        const item = db.prepare('SELECT photo, photo_mime FROM clients WHERE id=?').get(Number(photo[1]));
        if (!item?.photo) return json(response, 404, { error: 'Фото нет.' });
        response.writeHead(200, { 'Content-Type': item.photo_mime, 'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff' });
        return response.end(item.photo);
      }
      if (photo && request.method === 'POST') {
        const body = await readBody(request);
        const mimeType = body.mime === 'image/png' ? 'image/png' : body.mime === 'image/jpeg' ? 'image/jpeg' : '';
        if (!mimeType || !/^data:image\/(png|jpeg);base64,/.test(body.data || '')) throw new Error('Выберите JPG или PNG.');
        const bytes = Buffer.from(body.data.split(',')[1], 'base64');
        if (bytes.length > 4_000_000) throw new Error('Фото должно быть меньше 4 МБ.');
        await makeBackup();
        const result = db.prepare('UPDATE clients SET photo=?, photo_mime=?, updated_at=CURRENT_TIMESTAMP WHERE id=?')
          .run(bytes, mimeType, Number(photo[1]));
        if (!result.changes) throw new Error('Клиент не найден.');
        return json(response, 200, { ok: true });
      }
      const record = url.pathname.match(/^\/api\/(clients|deals|documents|movements|tasks)(?:\/(\d+))?$/);
      if (record && (request.method === 'POST' || request.method === 'PUT')) {
        const [, table, rawId] = record;
        if ((request.method === 'PUT') !== Boolean(rawId)) return json(response, 405, { error: 'Неверный способ сохранения.' });
        const body = await readBody(request);
        await makeBackup();
        const id = atomic(() => {
          const saved=saveRecord(table,rawId ? Number(rawId) : null,body);
          savePeople(table,saved,body);
          return saved;
        });
        return json(response, 200, { id });
      }
      if (url.pathname === '/api/backup' && request.method === 'POST') {
        const target = await makeBackup(true);
        return json(response, 200, { path: target });
      }
      return json(response, 404, { error: 'Адрес не найден.' });
    }
    if (request.method !== 'GET') return json(response, 405, { error: 'Недопустимый запрос.' });
    const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    if (!['index.html', 'style.css', 'app.js', 'finance.mjs'].includes(requested) &&
        !/^assets\/(partner-a|center-b|center-c|center-d|center-e|self|coins)\.svg$/.test(requested)) {
      return json(response, 404, { error: 'Файл не найден.' });
    }
    const file = path.join(root, requested);
    response.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(file).pipe(response);
  } catch (error) {
    console.error(error);
    json(response, error.message?.includes('SQLITE') ? 500 : 400, { error: error.message || 'Ошибка сервера.' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Личная CRM запущена: http://${HOST}:${server.address().port}`);
  console.log(`Данные: ${dataDir}`);
  openBrowser();
});
server.on('error', error => {
  if (error.code === 'EADDRINUSE' && process.env.CRM_OPEN_BROWSER === '1') {
    console.log('CRM уже запущена. Открываю существующую страницу.');
    openBrowser();
    return;
  }
  console.error('Не удалось запустить CRM:', error.message);
  process.exitCode = 1;
});
