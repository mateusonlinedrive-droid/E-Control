import { Pool } from 'pg';
import { attachDatabasePool } from '@neon/functions';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { createHandler } from './api.mjs';

if(!process.env.DATABASE_URL||!process.env.INFONEXT_GOOGLE_CLIENT_ID)throw new Error('InfoNext service configuration is incomplete.');
const database=new URL(process.env.DATABASE_URL);
database.searchParams.set('sslmode','verify-full');
const pool=new Pool({connectionString:database.toString(),max:5,connectionTimeoutMillis:8000,idleTimeoutMillis:30000,query_timeout:12000});
attachDatabasePool(pool);
const keys=createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
async function verify(token){
  const {payload}=await jwtVerify(token,keys,{
    audience:process.env.INFONEXT_GOOGLE_CLIENT_ID,
    issuer:['accounts.google.com','https://accounts.google.com'],
    algorithms:['RS256'],clockTolerance:30,
    requiredClaims:['sub','email','email_verified','iat','exp'],
  });
  return payload;
}
export default createHandler(pool,verify);
