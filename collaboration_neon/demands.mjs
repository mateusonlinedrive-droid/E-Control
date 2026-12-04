// Operational permissions are independent from chat/admin permissions.
import {randomUUID,createHash} from 'node:crypto';
import {productionRoutes} from './production.mjs';
const clock=()=>new Date().toISOString();
export const businessDay=(value=new Date())=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(value);
export function demandRoutes({fail,fields,admin,audit}){
 const isSupervisor=(u)=>u.operational_role==='supervisor';
 function text(value,max,label,empty=false){
  if(typeof value!=='string'||(!empty&&!value.trim())||[...value.trim()].length>max||/[\p{Cc}\p{Cf}]/u.test(value.replace(/[\n\r\t]/g,'')))fail(422,`${label} inválido.`);
  return value.trim();
 }
 function day(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value)||value<'2000-01-01'||value>'2100-12-31')fail(422,'Informe uma data válida.');
  const d=new Date(value+'T12:00:00Z');if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value)fail(422,'Informe uma data válida.');return value;
 }
 function uuid(value){if(typeof value!=='string'||!/^[-a-f0-9]{36}$/i.test(value))fail(422,'Identificador inválido.');return value;}
 async function event(db,u,id,kind,detail=''){await db.query('INSERT INTO demand_events(demand_id,actor_id,kind,detail,at) VALUES($1,$2,$3,$4,$5)',[id,u.id,kind,detail,clock()]);}
 async function team(db,id){const row=(await db.query('SELECT * FROM teams WHERE id=$1 AND archived=false FOR UPDATE',[id])).rows[0];if(!row)fail(404,'Time não encontrado.');return row;}
 async function person(db,id){const row=(await db.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[id])).rows[0];if(!row||!row.enabled)fail(404,'Pessoa ativa não encontrada.');return row;}
 async function noOpen(db,id){if((await db.query("SELECT id FROM demands WHERE (assignee_id=$1 OR creator_id=$1) AND status IN ('todo','in_progress') LIMIT 1",[id])).rowCount)fail(409,'Conclua ou cancele as demandas em aberto antes de alterar este vínculo, cargo ou time.');}
 async function roster(db,u){
  if(!u.team_id||!u.operational_role)return [];
  const rows=(await db.query('SELECT id,name,email,operational_role,account_id,team_id FROM users WHERE team_id=$1 AND enabled=true ORDER BY name',[u.team_id])).rows;
  if(isSupervisor(u))return rows.filter(x=>['account','executor'].includes(x.operational_role)||x.id===u.id);
  if(u.operational_role==='account')return rows.filter(x=>x.id===u.id||x.account_id===u.id||x.operational_role==='supervisor');
  return rows.filter(x=>x.id===u.id||x.id===u.account_id||x.operational_role==='supervisor');
 }
 async function profile(db,u){
  const t=u.team_id?(await db.query('SELECT supervisor_id FROM teams WHERE id=$1 AND archived=false',[u.team_id])).rows[0]:null;
  const account=u.account_id?(await db.query('SELECT id,name FROM users WHERE id=$1 AND enabled=true AND team_id=$2',[u.account_id,u.team_id])).rows[0]:null;
  const supervisor=t?.supervisor_id?(await db.query('SELECT id,name FROM users WHERE id=$1 AND enabled=true',[t.supervisor_id])).rows[0]:null;
  const executors=u.operational_role==='account'?(await db.query("SELECT id,name FROM users WHERE account_id=$1 AND operational_role='executor' AND team_id=$2 AND enabled=true ORDER BY name",[u.id,u.team_id])).rows:[];
  return {operational_role:u.operational_role??null,account_id:account?.id??null,account_name:account?.name??null,supervisor_id:supervisor?.id??null,supervisor_name:supervisor?.name??null,executors};
 }
 async function scope(db,u){
  const args=[];let sql='1=0';
  if(u.team_id&&u.operational_role){
   args.push(u.team_id);sql='d.team_id=$1';
   if(u.operational_role==='account'){
    const executors=(await db.query("SELECT id FROM users WHERE account_id=$1 AND team_id=$2 AND operational_role='executor' AND enabled=true",[u.id,u.team_id])).rows;
    const ids=[u.id,...executors.map(x=>x.id)];const slots=ids.map(id=>{args.push(id);return '$'+args.length;});args.push(u.id);
    sql+=` AND (d.assignee_id IN (${slots.join(',')}) OR d.creator_id=$${args.length})`;
   }else if(u.operational_role==='executor'){
    args.push(u.id,u.account_id||'');sql+=" AND d.assignee_id=$2 AND (d.creator_id=$3 OR d.creator_kind='supervisor' OR d.creator_id=$2)";
   }
  }
  return {sql,args};
 }
 const selection='d.*, a.name AS assignee_name, c.name AS creator_name';
 const joins=' FROM demands d JOIN users a ON a.id=d.assignee_id JOIN users c ON c.id=d.creator_id';
 async function get(db,u,id,lock=false){
  const s=await scope(db,u);s.args.push(id);
  const row=(await db.query(`SELECT ${selection}${joins} WHERE (${s.sql}) AND d.id=$${s.args.length}${lock?' FOR UPDATE OF d':''}`,s.args)).rows[0];
  if(!row)fail(404,'Demanda não encontrada para este acesso.');return row;
 }
 function rights(u,d){return {can_edit:d.creator_id===u.id||isSupervisor(u),can_progress:d.assignee_id===u.id||d.creator_id===u.id||isSupervisor(u)};}
 const production=productionRoutes({fail,fields,day,text,uuid,businessDay,clock,get,scope,rights,event,roster});
 async function route(db,u,request,url,body){
  const path=url.pathname,method=request.method;
  if(path==='/v1/operations'&&method==='GET'){
   const people=await roster(db,u),extra=await profile(db,u);
   return {profile:extra,people,today:businessDay(),features:{store_goals:1,production_reports:1,self_demands:1},can_create:['account','supervisor','executor'].includes(u.operational_role)&&!!u.team_id,
    assignees:people.filter(x=>u.operational_role==='executor'?x.id===u.id:u.operational_role==='account'?x.operational_role==='executor'&&x.account_id===u.id:isSupervisor(u)&&['account','executor'].includes(x.operational_role))};
  }
  if(path==='/v1/admin/operations'&&method==='GET'){
   admin(u);return {is_master:u.role==='master',people:(await db.query('SELECT id,name,email,role,team_id,enabled,operational_role,account_id FROM users ORDER BY name')).rows,
    teams:(await db.query('SELECT id,name,supervisor_id FROM teams WHERE archived=false ORDER BY name')).rows};
  }
  const job=path.match(/^\/v1\/admin\/users\/([^/]+)\/operation$/);
  if(job&&method==='PUT'){
   admin(u);fields(body,['operational_role','account_id']);const target=await person(db,job[1]);
   const role=body.operational_role??null,accountId=body.account_id??null;
   if(![null,'account','executor'].includes(role))fail(422,'Supervisor deve ser designado pelo Master na configuração do time.');
   if(target.operational_role==='supervisor')fail(409,'Remova a designação de Supervisor no time antes de mudar o cargo.');
   if(role&&!target.team_id)fail(409,'Atribua a pessoa a um time antes de definir o cargo operacional.');
   if(role!=='executor'&&accountId)fail(422,'Somente Executores podem ter um Account responsável.');
   if(role==='executor'&&!accountId)fail(422,'Selecione o Account responsável pelo Executor.');
   if(role==='executor'){
    if(accountId===target.id)fail(422,'Uma pessoa não pode ser seu próprio responsável.');
    const account=await person(db,accountId);
    if(account.operational_role!=='account'||account.team_id!==target.team_id)fail(409,'O responsável deve ser um Account ativo do mesmo time.');
   }
   if(role!==target.operational_role||accountId!==target.account_id){
    await noOpen(db,target.id);
    if((await db.query('SELECT id FROM users WHERE account_id=$1 LIMIT 1',[target.id])).rowCount)fail(409,'Desvincule os Executores antes de mudar o cargo do Account.');
   }
   await db.query('UPDATE users SET operational_role=$1,account_id=$2 WHERE id=$3',[role,accountId,target.id]);
   await audit(db,u,'operation_role',target.id,`${role||'none'}; account=${accountId||'none'}`);return {ok:true};
  }
  const supervisor=path.match(/^\/v1\/admin\/teams\/([^/]+)\/supervisor$/);
  if(supervisor&&method==='PUT'){
   if(u.role!=='master')fail(403,'Somente o Master pode designar ou remover Supervisores.');
   fields(body,['supervisor_id']);const t=await team(db,supervisor[1]);const id=body.supervisor_id??null;
   if(id===t.supervisor_id)return {ok:true};
   if(t.supervisor_id){await noOpen(db,t.supervisor_id);await db.query('UPDATE users SET operational_role=NULL WHERE id=$1',[t.supervisor_id]);}
   if(id){
    const target=await person(db,id);
    if(target.team_id!==t.id)fail(409,'O Supervisor deve pertencer ao mesmo time.');
    if(target.account_id)fail(409,'Desvincule o Account do Executor antes de designar o Supervisor.');
    if((await db.query('SELECT id FROM users WHERE account_id=$1 LIMIT 1',[id])).rowCount)fail(409,'Desvincule os Executores deste Account antes de designar o Supervisor.');
    if((await db.query('SELECT id FROM teams WHERE supervisor_id=$1 AND id<>$2',[id,t.id])).rowCount)fail(409,'Esta pessoa já supervisiona outro time.');
    await noOpen(db,id);await db.query("UPDATE users SET operational_role='supervisor',account_id=NULL WHERE id=$1",[id]);
   }
   await db.query('UPDATE teams SET supervisor_id=$1 WHERE id=$2',[id,t.id]);await audit(db,u,'team_supervisor',t.id,id||'none');return {ok:true};
  }
  if(!path.startsWith('/v1/demands'))return undefined;
  const productionResult=await production.route(db,u,request,url,body);
  if(productionResult!==undefined)return productionResult;
  if(path==='/v1/demands/summary'&&method==='GET'){
   const s=await scope(db,u);const rows=(await db.query(`SELECT d.assignee_id,a.name,a.operational_role, d.status,d.due_date${joins} WHERE ${s.sql}`,s.args)).rows;
   const people=(await roster(db,u)).filter(x=>['account','executor'].includes(x.operational_role)&&(u.operational_role!=='executor'||x.id===u.id));
   const summaries=people.map(p=>({id:p.id,name:p.name,operational_role:p.operational_role,todo:0,in_progress:0,completed:0,overdue:0,today:0}));
   const lookup=new Map(summaries.map(x=>[x.id,x])),today=businessDay();
   for(const row of rows){if(row.status==='cancelled')continue;let entry=lookup.get(row.assignee_id);if(!entry)continue;entry[row.status]++;if(row.status!=='completed'){if(row.due_date<today)entry.overdue++;if(row.due_date===today)entry.today++;}}
   return {today,user_id:u.id,operational_role:u.operational_role??null,summaries};
  }
  if(path==='/v1/demands'&&method==='GET'){
   const s=await scope(db,u);let where=s.sql;
   function add(sql,value){s.args.push(value);where+=' AND '+sql.replace('?', '$'+s.args.length);}
   const status=url.searchParams.get('status');
   if(status==='pending')where+=" AND d.status IN ('todo','in_progress')";
   else if(status==='overdue') {where+=" AND d.status IN ('todo','in_progress')";add('d.due_date<?',businessDay());}
   else if(status){if(!['todo','in_progress','completed','cancelled'].includes(status))fail(422,'Situação inválida.');add('d.status=?',status);}
   else where+=" AND d.status<>'cancelled'";
   if(url.searchParams.get('assignee'))add('d.assignee_id=?',url.searchParams.get('assignee'));
   if(url.searchParams.get('priority')){const priority=url.searchParams.get('priority');if(!['normal','high','urgent'].includes(priority))fail(422,'Prioridade inválida.');add('d.priority=?',priority);}
   const q=url.searchParams.get('q');if(q){if(q.length>120)fail(422,'Busca muito longa.');s.args.push('%'+q.toLowerCase()+'%');where+=` AND (lower(d.title) LIKE $${s.args.length} OR lower(d.brand_name) LIKE $${s.args.length} OR d.id IN (SELECT demand_id FROM demand_store_goals WHERE lower(store_name) LIKE $${s.args.length}))`;}
   const offset=Number(url.searchParams.get('offset')||0);if(!Number.isInteger(offset)||offset<0||offset>100000)fail(422,'Página inválida.');
   const rows=(await db.query(`SELECT ${selection}${joins} WHERE ${where} ORDER BY d.due_date ASC,d.created_at DESC,d.id ASC LIMIT 61 OFFSET ${offset}`,s.args)).rows;
   const states=await production.progress(db,rows.slice(0,60).map(d=>d.id));
   return {items:rows.slice(0,60).map(d=>({...d,...rights(u,d),production:states.get(d.id)})),has_more:rows.length>60,next_offset:offset+60,today:businessDay()};
  }
  if(path==='/v1/demands'&&method==='POST'){
   fields(body,['title','description','brand_name','due_date','priority','assignee_id','checklist','client_id','store_goals']);
   if(!['account','supervisor','executor'].includes(u.operational_role)||!u.team_id)fail(403,'Defina um cargo operacional e um time para criar demandas.');
   const target=await person(db,body.assignee_id);
   if(target.team_id!==u.team_id||!(u.operational_role==='executor'?target.id===u.id:u.operational_role==='account'?target.operational_role==='executor'&&target.account_id===u.id:['account','executor'].includes(target.operational_role)))fail(403,'Você não pode atribuir demandas a esta pessoa.');
   const value={title:text(body.title,160,'Título'),description:text(body.description??'',4000,'Descrição',true),brand_name:text(body.brand_name,150,'Marca'),due_date:day(body.due_date),priority:body.priority??'normal',assignee_id:target.id,checklist:body.checklist??[]};
   const storeGoals=production.goalsInput(body.store_goals);
   if(body.store_goals!==undefined)value.store_goals=storeGoals;
   if(!['normal','high','urgent'].includes(value.priority)||!Array.isArray(value.checklist)||value.checklist.length>12)fail(422,'Prioridade ou checklist inválido.');
   value.checklist=value.checklist.map(x=>text(x,160,'Item do checklist'));const clientId=uuid(body.client_id),hash=createHash('sha256').update(JSON.stringify(value)).digest('hex');
   const old=(await db.query('SELECT * FROM demands WHERE creator_id=$1 AND client_id=$2',[u.id,clientId])).rows[0];
   if(old){if(old.request_hash!==hash)fail(409,'O pedido já foi usado para outra demanda.');return {...await get(db,u,old.id),...rights(u,old)};}
   const id=randomUUID(),at=clock(),checklist=value.checklist.map(t=>({id:randomUUID(),text:t,done:false}));
   await db.query("INSERT INTO demands(id,team_id,creator_id,creator_kind,assignee_id,title,description,brand_name,due_date,priority,status,checklist,version,created_at,updated_at,client_id,request_hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'todo',$11,1,$12,$12,$13,$14)",[id,u.team_id,u.id,u.operational_role,target.id,value.title,value.description,value.brand_name,value.due_date,value.priority,JSON.stringify(checklist),at,clientId,hash]);
   await production.createGoals(db,id,storeGoals);
   await event(db,u,id,'created','Demanda criada');return {...await get(db,u,id),can_edit:true,can_progress:true};
  }
  const match=path.match(/^\/v1\/demands\/([^/]+)(?:\/(comments))?$/);
  if(!match)fail(404,'Recurso não encontrado.');const id=match[1];let d=await get(db,u,id,method==='PATCH');
  if(match[2]==='comments'&&method==='POST'){
   fields(body,['body','client_id']);const content=text(body.body,2000,'Comentário'),clientId=uuid(body.client_id);
   const existing=(await db.query('SELECT * FROM demand_comments WHERE author_id=$1 AND client_id=$2',[u.id,clientId])).rows[0];
   if(existing){if(existing.demand_id!==id||existing.body!==content)fail(409,'Pedido de comentário já utilizado.');return {ok:true};}
   const count=(await db.query('SELECT COUNT(*) AS total FROM demand_comments WHERE author_id=$1 AND at>$2',[u.id,new Date(Date.now()-60000).toISOString()])).rows[0];
   if(Number(count.total)>=30)fail(429,'Aguarde antes de comentar novamente.');
   await db.query('INSERT INTO demand_comments(demand_id,author_id,body,client_id,at) VALUES($1,$2,$3,$4,$5)',[id,u.id,content,clientId,clock()]);return {ok:true};
  }
  if(method==='PATCH'&&!match[2]){
   fields(body,['version','status','title','description','brand_name','due_date','priority','checklist_updates']);
   if(body.version!==d.version)fail(409,'Esta demanda mudou. Atualize os detalhes antes de salvar.');
   const permissions=rights(u,d);
   if(!permissions.can_progress)fail(403,'Você pode acompanhar esta demanda, mas não alterá-la.');
   const changes=[];
   if(body.brand_name!==undefined&&body.brand_name!==d.brand_name&&(await production.progress(db,[id])).get(id).has_goals)fail(409,'As lojas desta demanda são definidas pelas metas. Preserve a identificação das lojas.');
   for(const key of ['title','description','brand_name','due_date','priority'])if(Object.hasOwn(body,key)){
    if(!permissions.can_edit)fail(403,'Somente o criador ou o Supervisor do time pode editar os dados da demanda.');
    const value=key==='due_date'?day(body[key]):key==='priority'?body[key]:text(body[key],key==='description'?4000:key==='brand_name'?150:160,key,key==='description');
    if(key==='priority'&&!['normal','high','urgent'].includes(value))fail(422,'Prioridade inválida.');
    if(value!==d[key]){d[key]=value;changes.push(key);}
   }
   let checklist=Array.isArray(d.checklist)?d.checklist:JSON.parse(d.checklist);
   if(body.checklist_updates!==undefined){
    if(!Array.isArray(body.checklist_updates)||body.checklist_updates.length>12)fail(422,'Checklist inválido.');
    for(const update of body.checklist_updates){fields(update,['id','done']);const item=checklist.find(x=>x.id===update.id);if(!item||typeof update.done!=='boolean')fail(422,'Item do checklist inválido.');item.done=update.done;}
    if(d.status==='completed'&&checklist.some(x=>!x.done))fail(409,'Reabra a demanda antes de desmarcar itens.');changes.push('checklist');
   }
   if(body.status!==undefined&&body.status!==d.status){
    if(!['todo','in_progress','completed','cancelled'].includes(body.status))fail(422,'Situação inválida.');
    if((body.status==='cancelled'||d.status==='cancelled')&&!permissions.can_edit)fail(403,'Somente o criador ou Supervisor pode cancelar ou reabrir uma demanda cancelada.');
    if(body.status==='completed'&&checklist.some(x=>!x.done))fail(409,'Conclua todos os itens do checklist antes de finalizar.');
    if(body.status==='completed')await production.assertComplete(db,id);
    d.status=body.status;d.completed_at=d.status==='completed'?clock():null;changes.push('status:'+d.status);
   }
   if(!changes.length)return {...d,...permissions};
   await db.query('UPDATE demands SET title=$1,description=$2,brand_name=$3,due_date=$4,priority=$5,status=$6,checklist=$7,completed_at=$8,updated_at=$9,version=version+1 WHERE id=$10',[d.title,d.description,d.brand_name,d.due_date,d.priority,d.status,JSON.stringify(checklist),d.completed_at,clock(),id]);
   await event(db,u,id,'updated',changes.join(', '));d=await get(db,u,id);
   if(body.checklist_updates!==undefined&&d.status!=='cancelled'&&d.status!=='completed'&&(await production.progress(db,[id])).get(id).goals_met)d=await production.synchronize(db,u,d);
  }
  if(!['GET','PATCH'].includes(method)||match[2])fail(404,'Recurso não encontrado.');
  const comments=(await db.query('SELECT c.id,c.body,c.at,u.name AS author_name FROM demand_comments c JOIN users u ON u.id=c.author_id WHERE c.demand_id=$1 ORDER BY c.id DESC LIMIT 50',[id])).rows.reverse();
  const events=(await db.query('SELECT e.id,e.kind,e.detail,e.at,u.name AS actor_name FROM demand_events e JOIN users u ON u.id=e.actor_id WHERE e.demand_id=$1 ORDER BY e.id DESC LIMIT 50',[id])).rows.reverse();
  return {...d,...rights(u,d),production:await production.detail(db,d),comments,events,today:businessDay()};
 }
 async function beforeTeamChange(db,u,target,tid){
  if(tid===target.team_id)return;
  if(target.operational_role==='supervisor')fail(409,'O Master deve remover a designação de Supervisor antes de mudar seu time.');
  await noOpen(db,target.id);
  if((await db.query('SELECT id FROM users WHERE account_id=$1 LIMIT 1',[target.id])).rowCount)fail(409,'Desvincule os Executores antes de mudar o time do Account.');
  await db.query('UPDATE users SET operational_role=NULL,account_id=NULL WHERE id=$1',[target.id]);
 }
 async function beforeArchive(db,u,tid){
  if((await db.query("SELECT id FROM demands WHERE team_id=$1 AND status IN ('todo','in_progress') LIMIT 1",[tid])).rowCount)fail(409,'Conclua ou cancele as demandas do time antes de arquivá-lo.');
  const t=await team(db,tid);if(t.supervisor_id&&u.role!=='master')fail(403,'Somente o Master pode arquivar um time com Supervisor designado.');
  await db.query('UPDATE teams SET supervisor_id=NULL WHERE id=$1',[tid]);
  await db.query('UPDATE users SET operational_role=NULL,account_id=NULL WHERE team_id=$1',[tid]);
 }
 return {route,profile,beforeTeamChange,beforeArchive,noOpen};
}
