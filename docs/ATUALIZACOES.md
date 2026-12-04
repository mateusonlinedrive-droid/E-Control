# Atualizações do E-Control

O nome atual do aplicativo é **E-Control**. Instalações antigas podem exibir o nome InfoNext até receberem uma atualização compatível.

## Para quem usa

1. Abra o aplicativo e clique em **Verificar atualizações**.
2. Aguarde o download da nova versão.
3. Salve suas edições e feche o aplicativo.
4. Aguarde a instalação e a verificação de inicialização.

O download é público. Não é necessário entrar no GitHub nem informar chaves. O atualizador verifica a assinatura Ed25519, o tamanho e o hash do pacote antes da instalação. Se a verificação da nova abertura falhar, ele tenta reabrir a versão anterior.

O acesso ao aplicativo e à planilha continua dependendo das permissões da empresa e do Google.

## Compatibilidade com as instalações existentes

O repositório principal do produto é **E-Control**. O endereço **InfoNext-App** permanece como canal de compatibilidade usado por instaladores já distribuídos.

Os nomes técnicos `InfoNext-update.json`, `InfoNext-update.sig` e `InfoNext-VERSAO-win64.zip` são mantidos para que essas instalações reconheçam os pacotes. Essa compatibilidade não muda o nome do produto.

## Para publicar uma próxima versão

Cada publicação exige aprovação específica do responsável. Prepare, assine e valide a versão antes de enviar.

Enquanto as instalações distribuídas usarem o canal InfoNext-App, publique nele também os arquivos de atualização aprovados. Os metadados assinados devem identificar o repositório esperado pelo atualizador. Alterar apenas o endereço ou o texto de um manifesto invalida a compatibilidade ou a assinatura.

Nunca envie tokens de usuários, configurações pessoais ou a chave privada do publicador. Os arquivos públicos de identidade do aplicativo e a chave pública do atualizador têm finalidades diferentes dos dados de login de cada pessoa.
