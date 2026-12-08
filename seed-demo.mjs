import {spawn} from 'node:child_process';
import {once} from 'node:events';
const child=spawn(process.execPath,['server.mjs'],{cwd:import.meta.dirname,env:{...process.env,CRM_PORT:'0',CRM_OPEN_BROWSER:'0'},windowsHide:true,stdio:['ignore','pipe','inherit']});
try {
 const url=await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('Start timeout')),10000);child.stdout.on('data',d=>{const m=String(d).match(/http:\/\/127\.0\.0\.1:\d+/);if(m){clearTimeout(t);resolve(m[0])}});child.on('exit',()=>{clearTimeout(t);reject(Error('Server exited'))})});
 const call=async(route,body)=>{const r=await fetch(url+route,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json',Origin:url}:{},body:body?JSON.stringify(body):undefined});const d=await r.json();if(!r.ok)throw Error(JSON.stringify(d));return d};
 const state=await call('/api/state');if(state.clients.length)throw Error('Database is not empty. Refusing to replace existing data.');
 const now=new Date(),date=now.toISOString().slice(0,10),due=new Date(now.getTime()+3*86400000).toISOString().slice(0,10);
 for(let i=1;i<=3;i++){
  const c=await call('/api/clients',{full_name:'Демо-клиент '+i,email:'demo'+i+'@example.invalid',notes:'Полностью синтетическая запись для портфолио'});
  await call('/api/deals',{client_id:c.id,paid_date:date,payment_received_on:i===3?'':date,center:'Демо-центр Б',flow:'mine',model:'fixed',client_amount:10000*i,to_center:3000*i,direction:'Демонстрационная программа '+i});
  await call('/api/tasks',{client_id:c.id,title:'Проверить комплект — пример '+i,due_on:due});
  await call('/api/documents',{client_id:c.id,title:'Учебный документ — образец',expires_on:new Date(now.getTime()+120*86400000).toISOString().slice(0,10)});
 }
 console.log('Created 3 synthetic clients, deals, tasks and documents.');
} finally {child.kill();if(child.exitCode===null)await once(child,'exit')}
