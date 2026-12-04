// Quantities are self-reported, audited and counted once. Google Sheets is not written here.
import {randomUUID,createHash} from 'node:crypto';

export function periodRange(period,date){
 const base=new Date(date+'T12:00:00Z');
 let start,end;
 if(period==='week'){
  start=new Date(base);start.setUTCDate(start.getUTCDate()-((start.getUTCDay()+6)%7));
  end=new Date(start);end.setUTCDate(end.getUTCDate()+6);
 }else if(period==='month'){
  start=new Date(Date.UTC(base.getUTCFullYear(),base.getUTCMonth(),1,12));
  end=new Date(Date.UTC(base.getUTCFullYear(),base.getUTCMonth()+1,0,12));
 }else throw new Error('Invalid period');
 return {start:start.toISOString().slice(0,10),end:end.toISOString().slice(0,10)};
}
const metricNames={invites_sent:'Convites enviados',samples_approved:'Amostras aprovadas'};
const number=x=>Number(x||0);
const empty=()=>({invites_sent:0,samples_approved:0});

export function productionRoutes({fail,fields,day,text,uuid,businessDay,clock,get,scope,rights,event,roster}){
 function quantity(value,allowZero=false){
  if(!Number.isSafeInteger(value)||value<(allowZero?0:1)||value>1000000)fail(422,'Informe uma quantidade inteira de '+(allowZero?'0':'1')+' a 1.000.000.');
  return value;
 }
 function goalsInput(input){
  if(input===undefined)return [];
  if(!Array.isArray(input)||input.length>30)fail(422,'Use até 30 lojas por demanda.');
  const seen=new Set();
  return input.map(row=>{
   fields(row,['store_name','invites_target','samples_target']);
   const name=text(row.store_name,150,'Loja').normalize('NFKC').replace(/\s+/g,' '),key=name.toLocaleLowerCase('pt-BR');
   if(seen.has(key))fail(422,'Cada loja deve aparecer somente uma vez nas metas.');seen.add(key);
   const invites=quantity(row.invites_target??0,true),samples=quantity(row.samples_target??0,true);
   if(!invites&&!samples)fail(422,'Defina uma meta de convites ou amostras aprovadas para cada loja.');
   return {store_name:name,store_key:key,invites_target:invites,samples_target:samples};
  });
 }
 async function createGoals(db,id,rows){
  for(const row of rows)await db.query('INSERT INTO demand_store_goals(id,demand_id,store_name,store_key,invites_target,samples_target) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),id,row.store_name,row.store_key,row.invites_target,row.samples_target]);
 }
 async function progress(db,ids,through=null){
  if(!ids.length)return new Map();
  const slots=ids.map((_,i)=>'$'+(i+1)).join(',');
  const goals=(await db.query(`SELECT * FROM demand_store_goals WHERE demand_id IN (${slots}) ORDER BY store_name,id`,ids)).rows;
  const args=[...ids];let where=`demand_id IN (${slots}) AND voided_at IS NULL`;
  if(through){args.push(through);where+=` AND performed_on<=$${args.length}`;}
  const counts=(await db.query(`SELECT demand_id,goal_id,metric,SUM(quantity) AS total FROM demand_production WHERE ${where} GROUP BY demand_id,goal_id,metric`,args)).rows;
  const result=new Map(ids.map(id=>[id,{goals:[],totals:empty(),targets:{invites_sent:0,samples_approved:0},has_goals:false,goals_met:false}]));
  for(const goal of goals){
   const item={...goal,invites_sent:0,samples_approved:0};const target=result.get(goal.demand_id);
   target.goals.push(item);target.has_goals=true;target.targets.invites_sent+=goal.invites_target;target.targets.samples_approved+=goal.samples_target;
  }
  for(const row of counts){
   const item=result.get(row.demand_id);item.totals[row.metric]+=number(row.total);
   const goal=item.goals.find(x=>x.id===row.goal_id);if(goal)goal[row.metric]+=number(row.total);
  }
  for(const item of result.values())item.goals_met=item.has_goals&&item.goals.every(g=>g.invites_sent>=g.invites_target&&g.samples_approved>=g.samples_target);
  return result;
 }
 async function detail(db,d){
  const state=(await progress(db,[d.id])).get(d.id);
  const entries=(await db.query('SELECT p.*,u.name AS author_name FROM demand_production p JOIN users u ON u.id=p.author_id WHERE p.demand_id=$1 ORDER BY p.created_at DESC,p.id DESC LIMIT 51',[d.id])).rows;
  return {...state,entries:entries.slice(0,50),entries_has_more:entries.length>50};
 }
 async function synchronize(db,u,d,{start=false,voided=false}={}){
  const state=(await progress(db,[d.id])).get(d.id),checklist=Array.isArray(d.checklist)?d.checklist:JSON.parse(d.checklist);
  let status=d.status;
  if(status!=='cancelled'){
   if(state.goals_met&&checklist.every(x=>x.done))status='completed';
   else if(voided&&state.has_goals&&status==='completed')status='in_progress';
   else if(start&&status==='todo')status='in_progress';
  }
  if(status!==d.status){
   await db.query('UPDATE demands SET status=$1,completed_at=$2,updated_at=$3,version=version+1 WHERE id=$4',[status,status==='completed'?clock():null,clock(),d.id]);
   await event(db,u,d.id,'updated','status:'+status);
  }else await db.query('UPDATE demands SET updated_at=$1,version=version+1 WHERE id=$2',[clock(),d.id]);
  return get(db,u,d.id);
 }
 async function assertComplete(db,id){
  const state=(await progress(db,[id])).get(id);
  if(state.has_goals&&!state.goals_met)fail(409,'Cumpra a meta de cada loja antes de concluir a demanda. O excedente de uma loja não substitui a meta de outra.');
 }
 async function full(db,u,id){
  const d=await get(db,u,id);return {...d,...rights(u,d),production:await detail(db,d),today:businessDay()};
 }
 async function report(db,u,{period,date,person,demandId}){
  let range=null,subject=null;
  if(demandId){
   const demand=await get(db,u,demandId);
   subject=(await db.query('SELECT id,name,operational_role,team_id FROM users WHERE id=$1',[demand.assignee_id])).rows[0];
  }else{
   if(!['week','month'].includes(period))fail(422,'Escolha semana ou mês.');
   range=periodRange(period,day(date));
   const allowed=(await roster(db,u)).filter(x=>u.operational_role==='executor'?x.id===u.id:['account','executor'].includes(x.operational_role)||x.id===u.id);
   subject=allowed.find(x=>x.id===(person||u.id));
   if(!subject)fail(404,'Pessoa não encontrada para este acesso.');
  }
  const s=await scope(db,u);s.args.push(subject.id);let where=`(${s.sql}) AND d.assignee_id=$${s.args.length}`;
  if(demandId){s.args.push(demandId);where+=` AND d.id=$${s.args.length}`;}
  // Only IDs and report fields cross this query; full descriptions and comments stay out.
  const tasks=(await db.query(`SELECT d.id,d.title,d.brand_name,d.status,d.due_date,d.completed_at FROM demands d WHERE ${where} ORDER BY d.due_date,d.id LIMIT 10001`,s.args)).rows;
  if(tasks.length>10000)fail(422,'Há muitas demandas para este relatório. Consulte o responsável para uma exportação ampliada.');
  const ids=tasks.map(x=>x.id),stores=new Map(),production=empty();
  const through=range?.end??null,states=await progress(db,ids,through);
  const goalTasks=tasks.filter(d=>d.status!=='cancelled'&&(!range||d.due_date>=range.start&&d.due_date<=range.end));
  const targetTotals=empty(),targetDone=empty();let goalsMet=0;
  for(const d of goalTasks){
   const state=states.get(d.id);if(state.goals_met)goalsMet++;
   for(const g of state.goals){
    const key=g.store_name.normalize('NFKC').toLocaleLowerCase('pt-BR');
    if(!stores.has(key))stores.set(key,{store_name:g.store_name,...empty(),invites_target:0,samples_target:0,goal_invites_done:0,goal_samples_done:0});
    const store=stores.get(key);
    store.invites_target+=g.invites_target;store.samples_target+=g.samples_target;
    store.goal_invites_done+=g.invites_sent;store.goal_samples_done+=g.samples_approved;
    targetTotals.invites_sent+=g.invites_target;targetTotals.samples_approved+=g.samples_target;
    targetDone.invites_sent+=g.invites_sent;targetDone.samples_approved+=g.samples_approved;
   }
  }
  let entries=[],entryCount=0;
  if(ids.length){
   const args=[...ids],slots=ids.map((_,i)=>'$'+(i+1)).join(',');let filter=`p.demand_id IN (${slots}) AND p.voided_at IS NULL`;
   if(range){args.push(range.start,range.end);filter+=` AND p.performed_on>=$${args.length-1} AND p.performed_on<=$${args.length}`;}
   const grouped=(await db.query(`SELECT p.store_name,p.metric,SUM(p.quantity) AS total,COUNT(*) AS entries FROM demand_production p WHERE ${filter} GROUP BY p.store_name,p.metric`,args)).rows;
   for(const row of grouped){
    const key=row.store_name.normalize('NFKC').toLocaleLowerCase('pt-BR');
    if(!stores.has(key))stores.set(key,{store_name:row.store_name,...empty(),invites_target:0,samples_target:0,goal_invites_done:0,goal_samples_done:0});
    stores.get(key)[row.metric]+=number(row.total);production[row.metric]+=number(row.total);entryCount+=number(row.entries);
   }
   entries=(await db.query(`SELECT p.store_name,p.metric,p.quantity,p.performed_on,p.note,u.name AS author_name,d.title AS demand_title FROM demand_production p JOIN users u ON u.id=p.author_id JOIN demands d ON d.id=p.demand_id WHERE ${filter} ORDER BY p.performed_on DESC,p.created_at DESC,p.id DESC LIMIT 200`,args)).rows;
  }
  const completed=tasks.filter(d=>d.status==='completed'&&d.completed_at&&(!range||businessDay(new Date(d.completed_at))>=range.start&&businessDay(new Date(d.completed_at))<=range.end));
  const relevant=tasks.filter(d=>!range||d.due_date>=range.start&&d.due_date<=range.end||completed.some(c=>c.id===d.id));
  const team=subject.team_id?(await db.query('SELECT name FROM teams WHERE id=$1',[subject.team_id])).rows[0]:null;
  return {schema:1,type:demandId?'demand':period,period:range,generated_at:clock(),timezone:'America/Sao_Paulo',
   person:{id:subject.id,name:subject.name,operational_role:subject.operational_role,team_name:team?.name??null},
   demand:demandId?tasks[0]:null,production,targets:targetTotals,goal_progress:targetDone,goal_tasks:goalTasks.filter(d=>states.get(d.id).has_goals).length,goal_tasks_met:goalsMet,
   completed_count:completed.length,task_count:relevant.length,stores:[...stores.values()].sort((a,b)=>a.store_name.localeCompare(b.store_name,'pt-BR')),
   tasks:relevant.map(d=>({...d,production:states.get(d.id)})),entries,entry_count:entryCount,entries_shown:entries.length,
   source:'Registros informados pela equipe no E-Control. Não há consulta automática ao TikTok Shop.'};
 }
 async function route(db,u,request,url,body){
  const path=url.pathname,method=request.method;
  if(path==='/v1/demands/reports'&&method==='GET')return report(db,u,{period:url.searchParams.get('period'),date:url.searchParams.get('date'),person:url.searchParams.get('person')});
  const route=path.match(/^\/v1\/demands\/([^/]+)\/(report|production|goals)(?:\/([^/]+)\/(void))?$/);
  if(!route)return undefined;
  const id=uuid(route[1]);const d=await get(db,u,id,['POST','PUT'].includes(method));
  if(route[2]==='report'&&method==='GET'&&!route[3])return report(db,u,{demandId:id});
  if(route[2]==='goals'&&method==='PUT'&&!route[3]){
   fields(body,['version','store_goals']);
   if(!rights(u,d).can_edit)fail(403,'Somente o criador ou Supervisor do time pode definir metas.');
   if(body.version!==d.version)fail(409,'A demanda mudou. Atualize os detalhes antes de alterar as metas.');
   if(!Array.isArray(body.store_goals))fail(422,'Informe a lista de lojas e metas.');
   const rows=goalsInput(body.store_goals),old=(await db.query('SELECT * FROM demand_store_goals WHERE demand_id=$1',[id])).rows;
   const removed=old.filter(g=>!rows.some(row=>row.store_key===g.store_key));
   for(const goal of removed)if((await db.query('SELECT id FROM demand_production WHERE goal_id=$1 LIMIT 1',[goal.id])).rowCount)fail(409,'Uma loja com lançamentos não pode ser removida. Preserve seu histórico e ajuste as quantidades da meta.');
   for(const goal of removed)await db.query('DELETE FROM demand_store_goals WHERE id=$1',[goal.id]);
   for(const row of rows){
    const previous=old.find(g=>g.store_key===row.store_key);
    if(previous)await db.query('UPDATE demand_store_goals SET invites_target=$1,samples_target=$2 WHERE id=$3',[row.invites_target,row.samples_target,previous.id]);
    else await createGoals(db,id,[row]);
   }
   // Adopt earlier legacy entries only when the original store matches exactly.
   const finalGoals=(await db.query('SELECT id,store_key FROM demand_store_goals WHERE demand_id=$1',[id])).rows;
   const legacy=(await db.query('SELECT id,store_name FROM demand_production WHERE demand_id=$1 AND goal_id IS NULL',[id])).rows;
   for(const entry of legacy){
    const key=entry.store_name.normalize('NFKC').replace(/\s+/g,' ').trim().toLocaleLowerCase('pt-BR');
    const goal=finalGoals.find(g=>g.store_key===key);
    if(goal)await db.query('UPDATE demand_production SET goal_id=$1 WHERE id=$2',[goal.id,entry.id]);
   }
   await event(db,u,id,'goals_updated',`Metas atualizadas · ${rows.length} loja(s)`);
   await synchronize(db,u,d,{voided:true});return full(db,u,id);
  }
  if(route[2]!=='production'||method!=='POST')fail(404,'Recurso não encontrado.');
  if(!rights(u,d).can_progress)fail(403,'Você pode acompanhar, mas não registrar a execução desta demanda.');
  if(route[3]){
   fields(body,['reason']);const reason=text(body.reason,500,'Motivo do estorno');
   const entry=(await db.query('SELECT * FROM demand_production WHERE id=$1 AND demand_id=$2 FOR UPDATE',[uuid(route[3]),id])).rows[0];
   if(!entry)fail(404,'Lançamento não encontrado.');
   if(!entry.voided_at){
    await db.query('UPDATE demand_production SET voided_at=$1,voided_by=$2,void_reason=$3 WHERE id=$4',[clock(),u.id,reason,entry.id]);
    await event(db,u,id,'production_voided',`${metricNames[entry.metric]}: -${entry.quantity} · ${entry.store_name}`);
    await synchronize(db,u,d,{voided:true});
   }
   return full(db,u,id);
  }
  fields(body,['goal_id','metric','quantity','performed_on','note','client_id']);
  if(!Object.hasOwn(metricNames,body.metric))fail(422,'Escolha convites enviados ou amostras aprovadas.');
  const when=day(body.performed_on);if(when>businessDay())fail(422,'A data do envio ou aprovação não pode estar no futuro.');
  const value={goal_id:body.goal_id??null,metric:body.metric,quantity:quantity(body.quantity),performed_on:when,note:text(body.note??'',1000,'Observação',true)};
  const clientId=uuid(body.client_id),hash=createHash('sha256').update(JSON.stringify({demand_id:id,...value})).digest('hex');
  const existing=(await db.query('SELECT * FROM demand_production WHERE author_id=$1 AND client_id=$2',[u.id,clientId])).rows[0];
  if(existing){if(existing.request_hash!==hash)fail(409,'Este pedido já foi usado para outro lançamento.');return full(db,u,id);}
  if(d.status==='cancelled')fail(409,'Reabra a demanda cancelada antes de registrar execução.');
  const recent=(await db.query('SELECT COUNT(*) AS total FROM demand_production WHERE author_id=$1 AND created_at>$2',[u.id,new Date(Date.now()-60000).toISOString()])).rows[0];
  if(number(recent.total)>=60)fail(429,'Aguarde um momento antes de registrar novos envios.');
  const goals=(await db.query('SELECT * FROM demand_store_goals WHERE demand_id=$1',[id])).rows;
  const goal=goals.find(g=>g.id===value.goal_id);
  if(goals.length&&!goal||!goals.length&&value.goal_id!==null)fail(422,'Selecione uma loja pertencente a esta demanda.');
  const store=goal?.store_name??d.brand_name;
  await db.query('INSERT INTO demand_production(id,demand_id,goal_id,store_name,performer_id,author_id,metric,quantity,performed_on,note,client_id,request_hash,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',[randomUUID(),id,value.goal_id,store,d.assignee_id,u.id,value.metric,value.quantity,when,value.note,clientId,hash,clock()]);
  await event(db,u,id,'production_recorded',`${metricNames[value.metric]}: +${value.quantity} · ${store}`);
  await synchronize(db,u,d,{start:true});return full(db,u,id);
 }
 return {route,goalsInput,createGoals,progress,detail,assertComplete,synchronize};
}
