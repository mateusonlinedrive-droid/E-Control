// HTTP contract shared with the desktop client. Authorization is enforced in PostgreSQL.
import { randomUUID } from 'node:crypto';
import { demandRoutes } from './demands.mjs';

const MASTER_EMAIL='mateus.online.drive@gmail.com';
class ApiError extends Error { constructor(status,message){super(message);this.status=status;} }
const fail=(status,message)=>{throw new ApiError(status,message);};
const address=value=>{
  if(typeof value!=='string')fail(422,'E-mail inválido.');
  value=value.trim().toLowerCase();
  if(value.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(value))fail(422,'E-mail inválido.');
  return value;
};
const now=()=>new Date().toISOString();
function fields(value,allowed){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))fail(422,'Campos inválidos.');
}
function name(value){
  if(typeof value!=='string'||!value.trim()||value.length>60||value.includes('\0'))fail(422,'Informe um nome de até 60 caracteres.');
  return value.trim();
}
function admin(user){if(!['admin','master'].includes(user.role))fail(403,'Apenas administradores podem realizar esta ação.');}
async function readBody(request){
  if(!request.body)return {};
  const reader=request.body.getReader();const chunks=[];let size=0;
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;
    if(size>20000){await reader.cancel();fail(413,'Requisição muito grande.');}chunks.push(value);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch{fail(400,'JSON inválido.');}
}

export function createHandler(pool,verify){
  const operations=demandRoutes({fail,fields,admin,audit});
  async function transaction(claims,action){
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '10000ms'");
      await db.query('SET LOCAL search_path = public, pg_temp');
      const email=address(claims.email);
      let user=(await db.query('SELECT * FROM users WHERE subject=$1 FOR UPDATE',[claims.sub])).rows[0];
      if(!user){
        const invited=(await db.query('SELECT * FROM users WHERE email=$1 FOR UPDATE',[email])).rows[0];
        if(invited?.subject&&invited.subject!==claims.sub)fail(403,'Esta conta não corresponde ao acesso autorizado.');
        if(!invited&&email!==MASTER_EMAIL)fail(403,'Seu acesso ainda não foi liberado. Peça a um administrador para adicionar seu e-mail.');
        if(invited){
          await db.query('UPDATE users SET subject=$1 WHERE id=$2',[claims.sub,invited.id]);user={...invited,subject:claims.sub};
        }else{
          const id=randomUUID();
          user=(await db.query("INSERT INTO users(id,subject,email,name,picture,role,enabled) VALUES($1,$2,$3,$4,'','master',true) RETURNING *",
            [id,claims.sub,email,String(claims.name||email).slice(0,150)])).rows[0];
        }
      }
      if(!user.enabled)fail(403,'Seu acesso ao chat foi desativado. Procure um administrador.');
      const googleName=String(claims.name||user.google_name||(user.name!==email?user.name:email)).slice(0,150);
      const values=[user.display_name||googleName,String(claims.picture||user.picture||'').slice(0,1000),googleName,user.id];
      await db.query('UPDATE users SET name=$1,picture=$2,google_name=$3 WHERE id=$4',values);
      user={...user,name:values[0],picture:values[1],google_name:googleName};
      const result=await action(db,user);await db.query('COMMIT');return result;
    }catch(error){await db.query('ROLLBACK').catch(()=>{});throw error;}
    finally{db.release();}
  }
  async function activeTeam(db,id){
    if(id===null||id===undefined)return;
    if(typeof id!=='string'||!(await db.query('SELECT id FROM teams WHERE id=$1 AND archived=false',[id])).rowCount)fail(404,'Time não encontrado.');
  }
  async function targetUser(db,id){
    const u=(await db.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[id])).rows[0];
    if(!u)fail(404,'Pessoa não encontrada.');return u;
  }
  async function profile(db,user){
    const team=user.team_id?(await db.query('SELECT name FROM teams WHERE id=$1 AND archived=false',[user.team_id])).rows[0]:null;
    return {...Object.fromEntries(['id','name','google_name','display_name','email','picture','role','enabled','team_id'].map(k=>[k,user[k]??null]).concat([['team_name',team?.name??null]])),...await operations.profile(db,user)};
  }
  async function audit(db,user,action,target,detail=''){
    await db.query('INSERT INTO admin_audit(actor_id,action,target_id,detail,at) VALUES($1,$2,$3,$4,$5)',[user.id,action,target,detail,now()]);
  }
  async function channelAccess(db,user,channel){
    if(channel==='general')return;
    if(typeof channel!=='string'||!channel.startsWith('team:'))fail(404,'Canal não encontrado.');
    const id=channel.slice(5);await activeTeam(db,id);
    if(user.team_id!==id)fail(403,'Você não pertence a este time.');
  }
  async function route(db,user,request,url,body){
    const path=url.pathname,method=request.method;
    const operational=await operations.route(db,user,request,url,body);
    if(operational!==undefined)return operational;
    if(path==='/v1/me'&&method==='GET')return profile(db,user);
    if(path==='/v1/me/profile'&&method==='PUT'){
      fields(body,['display_name','only_if_missing']);
      if(body.only_if_missing!==undefined&&typeof body.only_if_missing!=='boolean')fail(422,'Opção inválida.');
      if(body.only_if_missing&&(user.display_name||user.name!==user.email))return profile(db,user);
      let value=body.display_name;
      if(value!==null){
        if(typeof value!=='string'||![...value.trim()].length||[...value.trim()].length>80||/[\p{Cc}\p{Cf}]/u.test(value))fail(422,'Informe um nome de 1 a 80 caracteres, sem quebras de linha.');
        value=value.trim();
      }
      const effective=value||user.google_name||user.name;
      await db.query('UPDATE users SET display_name=$1,name=$2 WHERE id=$3',[value,effective,user.id]);
      return profile(db,{...user,display_name:value,name:effective});
    }
    if(path==='/v1/channels'&&method==='GET'){
      const result=[{id:'general',name:'Geral da empresa'}];
      if(user.team_id){const t=(await db.query('SELECT id,name FROM teams WHERE id=$1 AND archived=false',[user.team_id])).rows[0];
        if(t)result.push({id:'team:'+t.id,name:t.name});}return result;
    }
    if(path==='/v1/messages'&&['GET','POST'].includes(method)){
      const channel=url.searchParams.get('channel');await channelAccess(db,user,channel);
      if(method==='GET'){
        const after=Number(url.searchParams.get('after')||0),before=url.searchParams.has('before')?Number(url.searchParams.get('before')):null;
        if(!Number.isSafeInteger(after)||after<0||(before!==null&&(!Number.isSafeInteger(before)||before<1)))fail(422,'Página inválida.');
        const params=[channel];let comparison='';
        if(before!==null){comparison=' AND m.id<$2';params.push(before);}
        else if(after){comparison=' AND m.id>$2';params.push(after);}
        const forward=after&&before===null;
        const rows=(await db.query('SELECT m.id,m.body,m.sent_at,m.author_id,u.name,u.email FROM messages m JOIN users u ON m.author_id=u.id WHERE m.channel=$1'+comparison+' ORDER BY m.id '+(forward?'ASC':'DESC')+' LIMIT 100',params)).rows;
        return forward?rows:rows.reverse();
      }
      fields(body,['body','client_id']);
      if(typeof body.body!=='string'||!body.body.trim()||body.body.length>2000||body.body.includes('\0'))fail(422,'Escreva uma mensagem de até 2.000 caracteres.');
      if(typeof body.client_id!=='string'||!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(body.client_id))fail(422,'Identificador inválido.');
      const content=body.body.trim();
      const existing=(await db.query('SELECT id,channel,body FROM messages WHERE author_id=$1 AND client_id=$2',[user.id,body.client_id])).rows[0];
      if(existing){if(existing.channel!==channel||existing.body!==content)fail(409,'Este envio já foi usado para outra mensagem.');return {id:existing.id};}
      const count=(await db.query('SELECT COUNT(*) AS total FROM messages WHERE author_id=$1 AND sent_at>$2',[user.id,new Date(Date.now()-60000).toISOString()])).rows[0];
      if(Number(count.total)>=30)fail(429,'Aguarde um momento antes de enviar mais mensagens.');
      return (await db.query('INSERT INTO messages(channel,author_id,body,sent_at,client_id) VALUES($1,$2,$3,$4,$5) RETURNING id',[channel,user.id,content,now(),body.client_id])).rows[0];
    }
    if(!path.startsWith('/v1/admin/'))fail(404,'Recurso não encontrado.');
    admin(user);
    if(path==='/v1/admin/users'){
      if(method==='GET'){
        return (await db.query('SELECT u.id,u.name,u.email,u.picture,u.role,u.enabled,u.team_id,t.name AS team_name FROM users u LEFT JOIN teams t ON u.team_id=t.id AND t.archived=false ORDER BY u.name')).rows;
      }
      if(method==='POST'){
        fields(body,['email','team_id']);const email=address(body.email),tid=body.team_id??null;await activeTeam(db,tid);
        if((await db.query('SELECT id FROM users WHERE email=$1',[email])).rowCount)fail(409,'Este e-mail já está cadastrado.');
        const id=randomUUID();await db.query("INSERT INTO users(id,email,name,picture,role,team_id,enabled) VALUES($1,$2,$2,'','member',$3,true)",[id,email,tid]);
        await audit(db,user,'invite_user',id,email);return {id};
      }
    }
    if(path==='/v1/admin/teams'){
      if(method==='GET')return (await db.query('SELECT id,name FROM teams WHERE archived=false ORDER BY name')).rows;
      if(method==='POST'){
        fields(body,['name']);const title=name(body.name),key=title.toLowerCase();
        if((await db.query('SELECT id FROM teams WHERE name_key=$1',[key])).rowCount)fail(409,'Já existe um time com esse nome.');
        const id=randomUUID();await db.query('INSERT INTO teams(id,name,name_key,archived) VALUES($1,$2,$3,false)',[id,title,key]);
        await audit(db,user,'create_team',id,title);return {id,name:title};
      }
    }
    const team=path.match(/^\/v1\/admin\/teams\/([^/]+)$/);
    if(team&&['PATCH','DELETE'].includes(method)){
      const tid=team[1];await activeTeam(db,tid);
      // Lock the team while changing membership/channel availability.
      await db.query('SELECT id FROM teams WHERE id=$1 FOR UPDATE',[tid]);
      if(method==='PATCH'){
        fields(body,['name']);const title=name(body.name),key=title.toLowerCase();
        if((await db.query('SELECT id FROM teams WHERE name_key=$1 AND id<>$2',[key,tid])).rowCount)fail(409,'Já existe um time com esse nome.');
        await db.query('UPDATE teams SET name=$1,name_key=$2 WHERE id=$3',[title,key,tid]);
        await audit(db,user,'rename_team',tid,title);return {ok:true};
      }
      await operations.beforeArchive(db,user,tid);
      await db.query('UPDATE users SET team_id=NULL WHERE team_id=$1',[tid]);
      await db.query('UPDATE teams SET archived=true,name_key=NULL WHERE id=$1',[tid]);await audit(db,user,'archive_team',tid);
      return {ok:true,history_archived:true};
    }
    const person=path.match(/^\/v1\/admin\/users\/([^/]+)\/(team|role|access)$/);
    if(person&&method==='PUT'){
      const uid=person[1],kind=person[2],target=await targetUser(db,uid);
      if(kind==='team'){
        fields(body,['team_id']);const tid=body.team_id??null;await activeTeam(db,tid);
        await operations.beforeTeamChange(db,user,target,tid);
        await db.query('UPDATE users SET team_id=$1 WHERE id=$2',[tid,uid]);await audit(db,user,'assign_team',uid,tid||'');
      }else if(kind==='role'){
        fields(body,['role']);
        if(!['member','admin'].includes(body.role))fail(422,'Permissão inválida.');
        if(target.role==='master')fail(403,'A conta Master não pode ter sua permissão alterada.');
        if(body.role==='member'&&user.role!=='master')fail(403,'Somente o Master pode retirar a permissão de administrador.');
        await db.query('UPDATE users SET role=$1 WHERE id=$2',[body.role,uid]);await audit(db,user,'change_role',uid,body.role);
      }else{
        fields(body,['enabled']);if(typeof body.enabled!=='boolean')fail(422,'Acesso inválido.');
        if(target.role==='master')fail(403,'A conta Master não pode ser desativada.');
        if(target.role==='admin'&&user.role!=='master')fail(403,'Somente o Master pode desativar um administrador.');
        if(!body.enabled){
          if(target.operational_role==='supervisor'&&user.role!=='master')fail(403,'Somente o Master pode desativar um Supervisor.');
          if(target.operational_role==='supervisor')fail(409,'Remova a designação de Supervisor no time antes de desativar esta pessoa.');
          await operations.noOpen(db,target.id);
          if((await db.query('SELECT id FROM users WHERE account_id=$1 AND enabled=true LIMIT 1',[uid])).rowCount)fail(409,'Desvincule os Executores antes de desativar o Account.');
        }
        await db.query('UPDATE users SET enabled=$1 WHERE id=$2',[body.enabled,uid]);await audit(db,user,'change_access',uid,String(body.enabled));
      }return {ok:true};
    }
    if(path==='/v1/admin/audit'&&method==='GET')return (await db.query('SELECT a.id,a.action,a.target_id,a.detail,a.at,u.email AS actor FROM admin_audit a JOIN users u ON a.actor_id=u.id ORDER BY a.id DESC LIMIT 100')).rows;
    fail(404,'Recurso não encontrado.');
  }
  return {
    async fetch(request){
      try{
        const url=new URL(request.url);
        if(request.method==='GET'&&url.pathname==='/health'){
          await pool.query('SELECT id FROM public.users LIMIT 1');return response({service:'InfoNext Collaboration',status:'ok'});
        }
        const authorization=request.headers.get('authorization');
        if(!authorization?.startsWith('Bearer ')||authorization.length>16007)fail(401,'Faça login com Google.');
        let claims;try{claims=await verify(authorization.slice(7));}catch{fail(401,'A sessão Google expirou. Entre novamente.');}
        if(!claims?.sub||typeof claims.sub!=='string'||claims.email_verified!==true)fail(401,'O Google não confirmou esta identidade.');
        const body=['POST','PUT','PATCH'].includes(request.method)?await readBody(request):{};
        return response(await transaction(claims,(db,user)=>route(db,user,request,url,body)));
      }catch(error){
        if(error instanceof ApiError)return response({detail:error.message},error.status);
        if(error.code==='23505')return response({detail:'Outro usuário alterou este registro. Atualize a tela e tente novamente.'},409);
        if(['40001','40P01'].includes(error.code))return response({detail:'Outra alteração está em andamento. Tente novamente.'},409);
        // No connection strings, claims, request headers or SQL details in responses/logs.
        return response({detail:'O serviço está temporariamente indisponível. Tente novamente.'},503);
      }
    }
  };
}
function response(value,status=200){return Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});}
