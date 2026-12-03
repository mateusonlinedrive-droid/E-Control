"""Google-verified collaboration API with server-side team and role isolation."""
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
import os
import re
import threading
import time
import uuid

from fastapi import FastAPI, Depends, HTTPException, Header, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import (create_engine, MetaData, Table, Column, String, Integer, Boolean,
                        ForeignKey, UniqueConstraint, select, and_, event, text)
from sqlalchemy.exc import IntegrityError

MASTER_EMAIL='mateus.online.drive@gmail.com'
metadata=MetaData()
teams=Table('teams',metadata,Column('id',String(36),primary_key=True),Column('name',String(60),nullable=False),
            Column('name_key',String(60),unique=True,nullable=True),Column('archived',Boolean,nullable=False,default=False))
users=Table('users',metadata,Column('id',String(36),primary_key=True),Column('subject',String(255),unique=True),
            Column('email',String(254),unique=True,nullable=False),Column('name',String(150),nullable=False),
            Column('picture',String(1000),nullable=False,default=''),Column('role',String(10),nullable=False,default='member'),
            Column('team_id',String(36),ForeignKey('teams.id')),Column('enabled',Boolean,nullable=False,default=True))
messages=Table('messages',metadata,Column('id',Integer,primary_key=True,autoincrement=True),
               Column('channel',String(50),nullable=False,index=True),Column('author_id',String(36),ForeignKey('users.id'),nullable=False),
               Column('body',String(2000),nullable=False),Column('sent_at',String(40),nullable=False),
               Column('client_id',String(36),nullable=False),UniqueConstraint('author_id','client_id'))
audit=Table('admin_audit',metadata,Column('id',Integer,primary_key=True,autoincrement=True),
            Column('actor_id',String(36),ForeignKey('users.id'),nullable=False),Column('action',String(40),nullable=False),
            Column('target_id',String(100),nullable=False),Column('detail',String(1000),nullable=False),Column('at',String(40),nullable=False))


def now():return datetime.now(timezone.utc).isoformat()
def database_address(value):
    if value.startswith('postgres://'):return 'postgresql+psycopg://'+value[len('postgres://'):]
    if value.startswith('postgresql://'):return 'postgresql+psycopg://'+value[len('postgresql://'):]
    return value
def fail(status,message):raise HTTPException(status_code=status,detail=message)
def email(value):
    value=value.strip().casefold()
    if not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+',value) or len(value)>254:fail(422,'E-mail inválido.')
    return value


class StrictBody(BaseModel):model_config=ConfigDict(extra='forbid')
class TeamBody(StrictBody):name:str=Field(min_length=1,max_length=60)
class InviteBody(StrictBody):email:str=Field(max_length=254);team_id:str|None=None
class TeamAssignment(StrictBody):team_id:str|None=None
class RoleBody(StrictBody):role:str
class AccessBody(StrictBody):enabled:bool
class MessageBody(StrictBody):body:str=Field(min_length=1,max_length=2000);client_id:str=Field(min_length=36,max_length=36)


class GoogleVerifier:
    def __init__(self,audience):
        from cachecontrol import CacheControl
        import requests
        from google.auth.transport.requests import Request as GoogleRequest
        self.audience=audience;self.request=GoogleRequest(session=CacheControl(requests.Session()));self.lock=threading.Lock()
    def __call__(self,token):
        from google.oauth2.id_token import verify_oauth2_token
        with self.lock:return verify_oauth2_token(token,self.request,self.audience,clock_skew_in_seconds=30)


def create_app(database_url=None,audience=None,verifier=None):
    database_url=database_url or os.environ.get('INFONEXT_DATABASE_URL')
    audience=audience or os.environ.get('INFONEXT_GOOGLE_CLIENT_ID')
    if not database_url or not audience:raise RuntimeError('Configure INFONEXT_DATABASE_URL e INFONEXT_GOOGLE_CLIENT_ID no servidor.')
    database_url=database_address(database_url)
    engine=create_engine(database_url,pool_pre_ping=True,connect_args={'check_same_thread':False} if database_url.startswith('sqlite') else {})
    if database_url.startswith('sqlite'):
        @event.listens_for(engine,'connect')
        def configure_sqlite(connection,_):connection.execute('PRAGMA foreign_keys=ON');connection.execute('PRAGMA busy_timeout=10000')
    check=verifier or GoogleVerifier(audience)
    rate_lock=threading.Lock();rates={}
    @asynccontextmanager
    async def lifespan(app):
        yield
        engine.dispose()
    app=FastAPI(title='InfoNext Collaboration',version='1.0.0',lifespan=lifespan,docs_url=None,redoc_url=None)
    app.state.engine=engine

    @app.middleware('http')
    async def harden(request:Request,call_next):
        try:length=int(request.headers.get('content-length','0') or 0)
        except ValueError:return JSONResponse({'detail':'Tamanho inválido.'},status_code=400)
        if length>20000:return JSONResponse({'detail':'Requisição muito grande.'},status_code=413)
        size=0;chunks=[]
        async for chunk in request.stream():
            size+=len(chunk)
            if size>20000:return JSONResponse({'detail':'Requisição muito grande.'},status_code=413)
            chunks.append(chunk)
        request._body=b''.join(chunks)
        response=await call_next(request)
        response.headers['Cache-Control']='no-store'
        response.headers['X-Content-Type-Options']='nosniff'
        return response

    def context(authorization:str|None=Header(default=None)):
        if not authorization or not authorization.startswith('Bearer '):fail(401,'Faça login com Google.')
        token=authorization[7:]
        if len(token)>16000:fail(401,'Autorização inválida.')
        try:claims=check(token)
        except Exception:fail(401,'A sessão Google expirou. Entre novamente.')
        if claims.get('email_verified') is not True or not claims.get('sub'):fail(401,'O Google não confirmou esta identidade.')
        address=email(claims.get('email',''))
        with engine.begin() as db:
            user=db.execute(select(users).where(users.c.subject==claims['sub']).with_for_update()).mappings().first()
            if not user:
                invited=db.execute(select(users).where(users.c.email==address).with_for_update()).mappings().first()
                if invited and invited['subject'] and invited['subject']!=claims['sub']:fail(403,'Esta conta não corresponde ao acesso autorizado.')
                if not invited and address!=MASTER_EMAIL:fail(403,'Seu acesso ainda não foi liberado. Peça a um administrador para adicionar seu e-mail.')
                if invited:
                    db.execute(users.update().where(users.c.id==invited['id']).values(subject=claims['sub']))
                    uid=invited['id']
                else:
                    uid=str(uuid.uuid4())
                    db.execute(users.insert().values(id=uid,subject=claims['sub'],email=address,name=claims.get('name',address)[:150],picture='',role='master',enabled=True))
                user=db.execute(select(users).where(users.c.id==uid)).mappings().one()
            if not user['enabled']:fail(403,'Seu acesso ao chat foi desativado. Procure um administrador.')
            # Name/photo are Google claims; role and team are exclusively database fields.
            values={'name':str(claims.get('name') or address)[:150],'picture':str(claims.get('picture') or '')[:1000]}
            db.execute(users.update().where(users.c.id==user['id']).values(**values))
            user=dict(user,**values)
            yield db,user

    def admin(user):
        if user['role'] not in ('admin','master'):fail(403,'Apenas administradores podem realizar esta ação.')
    def active_team(db,tid):
        if tid is None:return
        if not db.execute(select(teams.c.id).where(and_(teams.c.id==tid,teams.c.archived==False))).first():fail(404,'Time não encontrado.')
    def target_user(db,uid):
        result=db.execute(select(users).where(users.c.id==uid).with_for_update()).mappings().first()
        if not result:fail(404,'Pessoa não encontrada.')
        return result
    def log(db,user,action,target,detail=''):
        db.execute(audit.insert().values(actor_id=user['id'],action=action,target_id=target,detail=detail,at=now()))
    def profile(db,user):
        team=db.execute(select(teams.c.name).where(and_(teams.c.id==user['team_id'],teams.c.archived==False))).scalar() if user['team_id'] else None
        return {k:user[k] for k in ('id','email','name','picture','role','team_id','enabled')}|{'team_name':team}
    def channel_access(db,user,channel):
        if channel=='general':return
        if not channel.startswith('team:'):fail(404,'Canal não encontrado.')
        tid=channel[5:];active_team(db,tid)
        if user['team_id']!=tid:fail(403,'Você não pertence a este time.')

    @app.get('/health')
    def health():
        with engine.connect() as db:db.execute(text('SELECT 1'))
        return {'service':'InfoNext Collaboration','status':'ok'}

    @app.get('/v1/me')
    def me(ctx=Depends(context)):
        db,user=ctx;return profile(db,user)

    @app.get('/v1/channels')
    def channels(ctx=Depends(context)):
        db,user=ctx;result=[{'id':'general','name':'Geral da empresa'}]
        if user['team_id']:
            item=db.execute(select(teams).where(and_(teams.c.id==user['team_id'],teams.c.archived==False))).mappings().first()
            if item:result.append({'id':'team:'+item['id'],'name':item['name']})
        return result

    @app.get('/v1/messages')
    def read_messages(channel:str,after:int=0,before:int|None=None,ctx=Depends(context)):
        db,user=ctx;channel_access(db,user,channel)
        query=select(messages.c.id,messages.c.body,messages.c.sent_at,messages.c.author_id,users.c.name,users.c.email).join(users,messages.c.author_id==users.c.id).where(messages.c.channel==channel)
        if before is not None:query=query.where(messages.c.id<before)
        elif after:query=query.where(messages.c.id>after)
        # Initial history and pagination return the latest 100 in chronological order.
        if after and before is None:query=query.order_by(messages.c.id.asc()).limit(100);rows=db.execute(query).mappings().all()
        else:rows=list(reversed(db.execute(query.order_by(messages.c.id.desc()).limit(100)).mappings().all()))
        return [dict(r) for r in rows]

    @app.post('/v1/messages')
    def send_message(channel:str,body:MessageBody,ctx=Depends(context)):
        db,user=ctx;channel_access(db,user,channel)
        content=body.body.strip()
        if not content:fail(422,'Escreva uma mensagem.')
        try:uuid.UUID(body.client_id)
        except ValueError:fail(422,'Identificador inválido.')
        existing=db.execute(select(messages.c.id,messages.c.channel,messages.c.body).where(and_(messages.c.author_id==user['id'],messages.c.client_id==body.client_id))).mappings().first()
        if existing:
            if existing['channel']!=channel or existing['body']!=content:fail(409,'Este envio já foi usado para outra mensagem.')
            return {'id':existing['id']}
        with rate_lock:
            stamp=time.monotonic();recent=[t for t in rates.get(user['id'],[]) if stamp-t<60]
            if len(recent)>=30:fail(429,'Aguarde um momento antes de enviar mais mensagens.')
            rates[user['id']]=recent+[stamp]
        result=db.execute(messages.insert().values(channel=channel,author_id=user['id'],body=content,sent_at=now(),client_id=body.client_id))
        return {'id':result.inserted_primary_key[0]}

    @app.get('/v1/admin/users')
    def list_users(ctx=Depends(context)):
        db,user=ctx;admin(user)
        return [profile(db,dict(r)) for r in db.execute(select(users).order_by(users.c.name)).mappings()]

    @app.get('/v1/admin/teams')
    def list_teams(ctx=Depends(context)):
        db,user=ctx;admin(user)
        return [dict(r) for r in db.execute(select(teams.c.id,teams.c.name).where(teams.c.archived==False).order_by(teams.c.name)).mappings()]

    @app.post('/v1/admin/teams')
    def create_team(body:TeamBody,ctx=Depends(context)):
        db,user=ctx;admin(user);name=body.name.strip()
        if not name:fail(422,'Informe o nome do time.')
        key=name.casefold()
        if db.execute(select(teams.c.id).where(teams.c.name_key==key)).first():fail(409,'Já existe um time com esse nome.')
        tid=str(uuid.uuid4());db.execute(teams.insert().values(id=tid,name=name,name_key=key,archived=False));log(db,user,'create_team',tid,name)
        return {'id':tid,'name':name}

    @app.patch('/v1/admin/teams/{tid}')
    def rename_team(tid:str,body:TeamBody,ctx=Depends(context)):
        db,user=ctx;admin(user);active_team(db,tid);name=body.name.strip()
        if not name:fail(422,'Informe um nome.')
        if db.execute(select(teams.c.id).where(and_(teams.c.name_key==name.casefold(),teams.c.id!=tid))).first():fail(409,'Já existe um time com esse nome.')
        db.execute(teams.update().where(teams.c.id==tid).values(name=name,name_key=name.casefold()));log(db,user,'rename_team',tid,name)
        return {'ok':True}

    @app.delete('/v1/admin/teams/{tid}')
    def delete_team(tid:str,ctx=Depends(context)):
        db,user=ctx;admin(user);active_team(db,tid)
        db.execute(users.update().where(users.c.team_id==tid).values(team_id=None))
        db.execute(teams.update().where(teams.c.id==tid).values(archived=True,name_key=None));log(db,user,'archive_team',tid)
        return {'ok':True,'history_archived':True}

    @app.post('/v1/admin/users')
    def invite(body:InviteBody,ctx=Depends(context)):
        db,user=ctx;admin(user);address=email(body.email);active_team(db,body.team_id)
        if db.execute(select(users.c.id).where(users.c.email==address)).first():fail(409,'Este e-mail já está cadastrado.')
        uid=str(uuid.uuid4());db.execute(users.insert().values(id=uid,email=address,name=address,role='member',team_id=body.team_id,enabled=True,picture=''))
        log(db,user,'invite_user',uid,address);return {'id':uid}

    @app.put('/v1/admin/users/{uid}/team')
    def assign(uid:str,body:TeamAssignment,ctx=Depends(context)):
        db,user=ctx;admin(user);target_user(db,uid);active_team(db,body.team_id)
        db.execute(users.update().where(users.c.id==uid).values(team_id=body.team_id));log(db,user,'assign_team',uid,body.team_id or '')
        return {'ok':True}

    @app.put('/v1/admin/users/{uid}/role')
    def role(uid:str,body:RoleBody,ctx=Depends(context)):
        db,user=ctx;admin(user);target=target_user(db,uid)
        if body.role not in ('member','admin'):fail(422,'Permissão inválida.')
        if target['role']=='master':fail(403,'A conta Master não pode ter sua permissão alterada.')
        if body.role=='member' and user['role']!='master':fail(403,'Somente o Master pode retirar a permissão de administrador.')
        db.execute(users.update().where(users.c.id==uid).values(role=body.role));log(db,user,'change_role',uid,body.role)
        return {'ok':True}

    @app.put('/v1/admin/users/{uid}/access')
    def access(uid:str,body:AccessBody,ctx=Depends(context)):
        db,user=ctx;admin(user);target=target_user(db,uid)
        if target['role']=='master':fail(403,'A conta Master não pode ser desativada.')
        if target['role']=='admin' and user['role']!='master':fail(403,'Somente o Master pode desativar um administrador.')
        db.execute(users.update().where(users.c.id==uid).values(enabled=body.enabled));log(db,user,'change_access',uid,str(body.enabled))
        return {'ok':True}

    @app.get('/v1/admin/audit')
    def activity(ctx=Depends(context)):
        db,user=ctx;admin(user)
        return [dict(r) for r in db.execute(select(audit.c.id,audit.c.action,audit.c.target_id,audit.c.detail,audit.c.at,users.c.email.label('actor')).join(users,audit.c.actor_id==users.c.id).order_by(audit.c.id.desc()).limit(100)).mappings()]

    @app.exception_handler(IntegrityError)
    def constraint_error(request,error):return JSONResponse({'detail':'Outro usuário alterou este registro. Atualize a tela e tente novamente.'},status_code=409)
    return app
