# InfoNext Collaboration

Serviço de login Google verificado, canal geral, canais por time e administração
do InfoNext. A configuração do aplicativo Windows contém apenas a URL HTTPS.

Implantação de avaliação: Blueprint `collaboration_server/render-free.yaml`.
Usa somente Web Service Free e PostgreSQL Free. Não há recurso pago nesse arquivo.
O banco gratuito Render expira após 30 dias e o serviço pode adormecer após 15
minutos sem requisições. Para dados reais de produção, usar PostgreSQL persistente
com backup e revisar a hospedagem antes do fim do período de teste.

O Blueprint de avaliação executa a criação idempotente do esquema antes de subir
o Uvicorn, pois o plano Free não oferece preDeployCommand. Manter uma instância.
O Blueprint `render.yaml` é uma proposta paga alternativa, desativada por padrão.

Configurar INFONEXT_GOOGLE_CLIENT_ID (identificador público do cliente OAuth
desktop). A conexão INFONEXT_DATABASE_URL é obtida do banco e fica somente no
servidor. Não usar client_secret ou tokens de usuários no servidor. O contêiner
aceita PostgreSQL e o serviço valida ID tokens Google e suas audiências.

O primeiro login Google confirmado de mateus.online.drive@gmail.com inicializa o
Master. Pessoas precisam ser adicionadas pelo e-mail em Pessoas e times. Não há
login de demonstração, senha padrão, autenticação simulada por variável nem
acesso administrativo baseado em valores enviados pelo cliente.

As conversas são armazenadas em PostgreSQL. Excluir um time arquiva seu canal e
remove as atribuições; não apaga o histórico permanentemente. Atribuir um novo
time revoga o acesso ao canal anterior em cada requisição subsequente. Admins
somente leem os canais geral e do próprio time, assim como outros participantes.

Docker: construir usando a raiz que contém collaboration_server e .dockerignore.
Não enviar app_config, .venv, bancos locais, credenciais, arquivos de usuário ou
o restante do aplicativo desktop. Há testes da API e do cliente no projeto local.
