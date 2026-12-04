# InfoNext no Neon Free

Alternativa sem cartão: PostgreSQL + Neon Function (Node.js 24).
Mantém o mesmo contrato `/v1` usado pelo cliente Windows e o mesmo esquema de dados
da versão FastAPI. O runtime injeta DATABASE_URL; o cliente desktop nunca a recebe.
A função recebe apenas o identificador OAuth público INFONEXT_GOOGLE_CLIENT_ID.

Instalação: `npm ci --ignore-scripts`. Testes: `npm test`.
Aplicar schema.sql uma vez no banco novo e implantar index.mjs empacotado com
esbuild, em ESM para Node 24. O teste aceita um verificador injetado somente no
módulo api.mjs; index.mjs sempre verifica assinatura, audiência, emissor,
expiração e e-mail confirmado de ID tokens Google.

O banco é consultado em transações, com bloqueios de linha. Não há cadastro aberto:
o primeiro Google login do Master inicia sua conta; os demais e-mails devem ser
adicionados por um administrador. Administradores não leem chats de outros times.
Só o Master retira Admins. A planilha continua com as permissões Google existentes.

Plano Free confirmado em https://neon.com/pricing (03/12/2026): sem cartão,
1 GB de PostgreSQL, 100 CU-horas/mês por projeto, 1 milhão de invocações de função,
10 horas de computação ativa e 400 horas de espera/mês. Uso sujeito às cotas.
O banco suspende após inatividade e desperta com novas consultas. Não foi
contratado plano pago. Antes de distribuir, validar o plano da organização,
o health check, o login real e a comunicação entre computadores.

Mensagens são texto simples. A função não registra tokens nem dados do banco
em erros. O limite de envio (30/minuto/pessoa) é conferido no próprio PostgreSQL.
Não publicar .env, .neon, node_modules ou credenciais. Nunca implantar fixtures.
